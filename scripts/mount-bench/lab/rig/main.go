// Command rig serves a worktree to a lab sandbox's mount daemon with the runner's real file server
// (src/runner-go/mountfs), in place of the runner, the apiserver relay and the Pod's exec stream.
//
// It starts `ctl mount ID` in a running gVisor container (runsc exec), and carries the kind-4
// frames between that process's stdio and mountfs.Server. Each direction is held to a one-way
// delay and a byte rate, so a round trip costs about what production's relay costs (fuse-optimization
// plan §2.2: 11 to 13 ms, 25 to 34 MB/s). The figures are flags; the report states them.
//
//	rig -root DIR -container ID [-delay 6ms] [-rate 30000000] [-stats FILE] [-exclude LIST] [-local LIST]
//
// It prints "mounted" once ctl says so, and on SIGTERM or SIGINT writes the server's stats as JSON,
// unmounts and exits.
package main

import (
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
	"os/exec"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"orbit/mountfs"
)

const (
	kindControl = 3
	kindMount   = 4
	frameHeader = 5
)

// A pipe delivers each payload delay after it finished crossing a link of the given rate, in order.
// At most window bytes are in flight; a writer past it waits, as the relay's pause does.
type pipe struct {
	delay  time.Duration
	rate   float64 // bytes per second; 0 is unlimited
	window int
	mu     sync.Mutex
	cond   *sync.Cond
	queue  []item
	bytes  int
	lastAt time.Time // when the link finishes sending what is already queued
	closed bool
}

type item struct {
	p  []byte
	at time.Time
}

func newPipe(delay time.Duration, rate float64, window int) *pipe {
	p := &pipe{delay: delay, rate: rate, window: window}
	p.cond = sync.NewCond(&p.mu)
	return p
}

func (p *pipe) put(b []byte) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	for !p.closed && p.bytes > 0 && p.bytes+len(b) > p.window {
		p.cond.Wait()
	}
	if p.closed {
		return io.ErrClosedPipe
	}
	now := time.Now()
	start := now
	if p.lastAt.After(start) {
		start = p.lastAt
	}
	end := start
	if p.rate > 0 {
		end = start.Add(time.Duration(float64(len(b)) / p.rate * float64(time.Second)))
	}
	p.lastAt = end
	p.queue = append(p.queue, item{b, end.Add(p.delay)})
	p.bytes += len(b)
	p.cond.Broadcast()
	return nil
}

func (p *pipe) get() ([]byte, error) {
	p.mu.Lock()
	for !p.closed && len(p.queue) == 0 {
		p.cond.Wait()
	}
	if len(p.queue) == 0 {
		p.mu.Unlock()
		return nil, io.EOF
	}
	it := p.queue[0]
	p.queue = p.queue[1:]
	p.mu.Unlock()
	if d := time.Until(it.at); d > 0 {
		time.Sleep(d)
	}
	p.mu.Lock()
	p.bytes -= len(it.p)
	p.cond.Broadcast()
	p.mu.Unlock()
	return it.p, nil
}

func (p *pipe) close() {
	p.mu.Lock()
	p.closed = true
	p.cond.Broadcast()
	p.mu.Unlock()
}

// link is mountfs.Link over the delayed pipes.
type link struct {
	up, down *pipe
	closing  sync.Once
	stop     func()
}

func (l *link) ReadFragment() ([]byte, error) { return l.up.get() }
func (l *link) WriteFragment(p []byte) error {
	return l.down.put(append([]byte(nil), p...))
}
func (l *link) Close() error { l.closing.Do(l.stop); return nil }

func writeFrame(w io.Writer, kind byte, p []byte) error {
	buf := make([]byte, frameHeader+len(p))
	buf[0] = kind
	binary.BigEndian.PutUint32(buf[1:], uint32(len(p)))
	copy(buf[frameHeader:], p)
	_, err := w.Write(buf)
	return err
}

func readFrame(r io.Reader) (byte, []byte, error) {
	var h [frameHeader]byte
	if _, err := io.ReadFull(r, h[:]); err != nil {
		return 0, nil, err
	}
	p := make([]byte, binary.BigEndian.Uint32(h[1:]))
	if _, err := io.ReadFull(r, p); err != nil {
		return 0, nil, err
	}
	return h[0], p, nil
}

func main() {
	root := flag.String("root", "", "the worktree to serve")
	runsc := flag.String("runsc", "runsc", "the runsc binary")
	runscRoot := flag.String("runsc-root", "", "runsc's --root")
	container := flag.String("container", "", "the lab sandbox's container id")
	delay := flag.Duration("delay", 6*time.Millisecond, "one-way delay of each direction")
	rate := flag.Float64("rate", 30e6, "bytes per second each direction carries; 0 is unlimited")
	window := flag.Int("window", 4<<20, "bytes in flight per direction before a writer waits")
	statsFile := flag.String("stats", "", "write the runner's mount stats here at the end")
	excludes := flag.String("exclude", "node_modules", "comma-separated excludes")
	locals := flag.String("local", "", "comma-separated local directories, kept on the sandbox's disk")
	readOnly := flag.Bool("read-only", false, "mount read-only")
	flag.Parse()
	if *root == "" || *container == "" {
		log.Fatal("-root and -container are required")
	}
	cfg := mountfs.Config{Root: *root, RunnerID: "lab-rig", ReadOnly: *readOnly, Logf: func(f string, a ...any) { log.Printf(f, a...) }}
	if *excludes != "" {
		for _, e := range splitComma(*excludes) {
			cfg.Excludes = append(cfg.Excludes, e)
		}
	}
	cfg.Locals = splitComma(*locals)
	rand.Read(cfg.MountID[:])
	rand.Read(cfg.K[:])
	id := hex.EncodeToString(cfg.MountID[:])
	server, err := mountfs.New(cfg)
	if err != nil {
		log.Fatal(err)
	}
	base := []string{}
	if *runscRoot != "" {
		base = append(base, "--root", *runscRoot)
	}
	args := append(base, "exec", *container, "/.orbit/init", "ctl", "mount", id)
	if *readOnly {
		args = append(args, "--read-only")
	}
	cmd := exec.Command(*runsc, args...)
	cmd.Stderr = os.Stderr
	stdin, _ := cmd.StdinPipe()
	stdout, _ := cmd.StdoutPipe()
	if err := cmd.Start(); err != nil {
		log.Fatal(err)
	}
	up := newPipe(*delay, *rate, *window)
	down := newPipe(*delay, *rate, *window)
	l := &link{up: up, down: down, stop: func() { up.close(); down.close(); stdin.Close() }}
	mounted := make(chan struct{})
	var once sync.Once
	go func() { // ctl → server
		defer up.close()
		for {
			kind, p, err := readFrame(stdout)
			if err != nil {
				return
			}
			switch kind {
			case kindMount:
				if up.put(p) != nil {
					return
				}
			case kindControl:
				var c map[string]json.RawMessage
				_ = json.Unmarshal(p, &c)
				if m, ok := c["mounted"]; ok {
					peer(server, m)
					once.Do(func() { close(mounted) })
				}
				log.Printf("ctl: %s", p)
			}
		}
	}()
	go func() { // server → ctl
		for {
			p, err := down.get()
			if err != nil {
				return
			}
			if writeFrame(stdin, kindMount, p) != nil {
				return
			}
		}
	}()
	if _, err := server.Open(l); err != nil {
		log.Fatal(err)
	}
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, syscall.SIGTERM, syscall.SIGINT)
	select {
	case <-mounted:
		fmt.Println("mounted", id)
	case <-server.Done():
		_, why := server.Ended()
		log.Fatalf("the mount ended before it was mounted: %s", why)
	case <-sig:
		os.Exit(1)
	}
	select {
	case <-sig:
	case <-server.Done():
		_, why := server.Ended()
		log.Printf("the mount ended: %s", why)
	}
	if *statsFile != "" {
		b, _ := json.Marshal(server.Stats())
		if err := os.WriteFile(*statsFile, b, 0o644); err != nil {
			log.Print(err)
		}
	}
	un := exec.Command(*runsc, append(base, "exec", *container, "/.orbit/init", "ctl", "unmount", id)...)
	un.Stdout, un.Stderr = os.Stderr, os.Stderr
	_ = un.Run()
	server.Close()
	_ = cmd.Wait()
}

// peer hands the daemon's `mounted` announcement to a server that reads it (newer mountfs), as the
// runner's mount client does; an older server has no such method and is left alone.
func peer(server *mountfs.Server, raw json.RawMessage) {
	var m struct {
		Features []string `json:"features"`
	}
	_ = json.Unmarshal(raw, &m)
	if p, ok := any(server).(interface{ PeerFeatures([]string) }); ok {
		p.PeerFeatures(m.Features)
	}
}

func splitComma(s string) []string {
	var out []string
	start := 0
	for i := 0; i <= len(s); i++ {
		if i == len(s) || s[i] == ',' {
			if i > start {
				out = append(out, s[start:i])
			}
			start = i + 1
		}
	}
	return out
}
