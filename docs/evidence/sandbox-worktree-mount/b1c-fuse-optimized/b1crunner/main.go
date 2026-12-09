// b1crunner is spike B1c's stand-in for the runner (not product code). It serves one directory with the mount plan's
// operations (section 6.3.5), watches it with inotify for the change stream (section 6.3.8), and reaches the daemon
// in the sandbox over the stdin and stdout of a command it starts (`kubectl exec -i ... b1cfs`), through a link model:
// one ordered stream each way, a fixed one-way delay and a throughput limit.
//
//	b1crunner serve -root DIR -rtt 22.08ms -down-mbps 33.8 -up-mbps 47.7 -ctl SOCK -- kubectl exec -i sbx -- b1cfs ...
//	b1crunner ctl SOCK barrier | drain | stall MS | cut | pause-watch MS | stats | reset | quit
package main

import (
	"bufio"
	"crypto/sha256"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
	"time"

	"b1cspike/wire"

	"golang.org/x/sys/unix"
)

func main() {
	if len(os.Args) > 1 && os.Args[1] == "ctl" {
		ctlClient(os.Args[2:])
		return
	}
	if len(os.Args) < 2 || os.Args[1] != "serve" {
		log.Fatal("usage: b1crunner serve [flags] -- COMMAND... | b1crunner ctl SOCK COMMAND")
	}
	fs := flag.NewFlagSet("serve", flag.ExitOnError)
	root := fs.String("root", "", "the directory served (the worktree's stand-in)")
	rtt := fs.Duration("rtt", 0, "the link's round trip; each way waits half")
	down := fs.Float64("down-mbps", 0, "runner to sandbox, MB/s (10^6 bytes); 0 is unlimited")
	up := fs.Float64("up-mbps", 0, "sandbox to runner, MB/s; 0 is unlimited")
	ctl := fs.String("ctl", "/tmp/b1c.sock", "control socket")
	opsRate := fs.Float64("ops-per-s", 1000, "section 4: operations per second (burst is twice that); 0 is unlimited")
	writeRate := fs.Float64("write-mibps", 64, "section 4: written MiB/s; 0 is unlimited")
	readRate := fs.Float64("read-mibps", 128, "section 4: read MiB/s; 0 is unlimited")
	_ = fs.Parse(os.Args[2:])
	if *root == "" || fs.NArg() == 0 {
		log.Fatal("serve needs -root and a command after --")
	}
	log.SetFlags(log.LstdFlags | log.Lmicroseconds)

	rootFd, err := unix.Open(*root, unix.O_PATH|unix.O_DIRECTORY|unix.O_CLOEXEC, 0)
	if err != nil {
		log.Fatalf("root: %v", err)
	}
	downLink := newLink(*rtt/2, *down*1e6)
	upLink := newLink(*rtt/2, *up*1e6)

	cmd := exec.Command(fs.Arg(0), fs.Args()[1:]...)
	cmd.Stderr = os.Stderr
	stdin, err := cmd.StdinPipe()
	if err != nil {
		log.Fatal(err)
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		log.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		log.Fatalf("start: %v", err)
	}
	go downLink.pump(stdin)
	pr, pw := io.Pipe()
	go upLink.pump(pw)
	go func() { // what the daemon sends enters the link as it arrives
		buf := make([]byte, 256<<10)
		for {
			n, err := stdout.Read(buf)
			if n > 0 {
				_, _ = upLink.Write(buf[:n])
			}
			if err != nil {
				pw.CloseWithError(err)
				return
			}
		}
	}()

	s := &server{root: *root, rootFd: rootFd, out: wire.NewWriter(downLink, 4<<20),
		mutQ: make(chan *wire.Msg, 4096), sem: make(chan struct{}, 32),
		table: map[uint64][sha256.Size]byte{}, shadow: map[string]wire.Attr{}, shadowT: map[string]string{},
		barrierWait: map[uint64]chan struct{}{}}
	s.st.Ops, s.st.Errors = map[string]*opStat{}, map[string]int64{}
	if *opsRate > 0 {
		s.opsLimit = newBucket(*opsRate, 2**opsRate)
	}
	if *writeRate > 0 {
		s.writeLimit = newBucket(*writeRate*(1<<20), *writeRate*(1<<20))
	}
	if *readRate > 0 {
		s.readLimit = newBucket(*readRate*(1<<20), *readRate*(1<<20))
	}
	// The watcher starts before the tree is walked, so no change during the walk is missed (section 6.3.7).
	w, err := newWatcher(s)
	if err != nil {
		log.Fatalf("inotify: %v", err)
	}
	s.w = w
	t0 := time.Now()
	w.mu.Lock()
	w.addTree("", false)
	w.mu.Unlock()
	s.st.WatchSetupMs = float64(time.Since(t0)) / 1e6
	log.Printf("watching %d directories under %s (%.0f ms); link rtt=%s down=%.1f MB/s up=%.1f MB/s; limits ops=%.0f/s write=%.0f MiB/s read=%.0f MiB/s",
		len(w.wdPath), *root, s.st.WatchSetupMs, *rtt, *down, *up, *opsRate, *writeRate, *readRate)
	go w.loop()
	go s.mutator()

	_ = os.Remove(*ctl)
	ln, err := net.Listen("unix", *ctl)
	if err != nil {
		log.Fatalf("ctl: %v", err)
	}
	quit := make(chan struct{})
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func() {
				defer c.Close()
				line, _ := bufio.NewReader(c).ReadString('\n')
				f := strings.Fields(line)
				if len(f) == 0 {
					return
				}
				ms := func() time.Duration {
					if len(f) < 2 {
						return 0
					}
					v, _ := strconv.Atoi(f[1])
					return time.Duration(v) * time.Millisecond
				}
				switch f[0] {
				case "barrier":
					fmt.Fprintf(c, "barrier %.1f ms\n", float64(s.barrier())/1e6)
				case "drain":
					fmt.Fprintf(c, "drain %.1f ms\n", float64(s.drainDaemon())/1e6)
				case "stall":
					downLink.stall(ms())
					upLink.stall(ms())
					fmt.Fprintf(c, "stalled both ways for %s at %s\n", ms(), time.Now().UTC().Format("15:04:05.000"))
				case "cut":
					downLink.cutNow()
					upLink.cutNow()
					fmt.Fprintf(c, "cut at %s; %s\n", time.Now().UTC().Format("15:04:05.000"), s.statsJSON())
				case "pause-watch":
					w.mu.Lock()
					w.paused = time.Now().Add(ms())
					w.mu.Unlock()
					fmt.Fprintf(c, "watcher paused for %s\n", ms())
				case "stats":
					fmt.Fprintf(c, "%s\n", s.statsJSON())
				case "reset":
					s.resetStats()
					fmt.Fprintln(c, "reset")
				case "quit":
					fmt.Fprintln(c, "bye")
					close(quit)
				default:
					fmt.Fprintf(c, "unknown %q\n", f[0])
				}
			}()
		}
	}()

	done := make(chan error, 1)
	go func() { done <- s.serve(wire.NewReader(pr)) }()
	select {
	case err := <-done:
		log.Printf("stream ended: %v", err)
	case <-quit:
		log.Printf("quit")
	}
	_ = cmd.Process.Signal(syscall.SIGKILL)
	_ = os.Remove(*ctl)
}

func ctlClient(args []string) {
	if len(args) < 2 {
		log.Fatal("usage: b1crunner ctl SOCK COMMAND [ARG]")
	}
	c, err := net.Dial("unix", args[0])
	if err != nil {
		log.Fatal(err)
	}
	defer c.Close()
	fmt.Fprintln(c, strings.Join(args[1:], " "))
	_, _ = io.Copy(os.Stdout, c)
}
