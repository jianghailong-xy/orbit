// b1cfs is spike B1c's prototype of the optimized mount daemon (mount plan sections 6.3.4 to 6.3.8). Not product code.
// It runs in the sandbox, started from pods/exec, and speaks to the runner stand-in over its stdin and stdout:
//   - the tree (every entry, loaded at mount by TREE) and a contents cache, answered locally;
//   - the change stream (CHANGE, TRUST, BARRIER) and the freshness rule (PING every 250 ms, answers from a view at most
//     750 ms old);
//   - BULKREAD per directory and read-ahead;
//   - F6's write path: every change is one round trip, answered after the runner's reply (variant D);
//   - the two relaxations the plan quantifies for the owner, W1 and W2 (write-behind), as labelled variants.
package main

import (
	"container/list"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"b1cspike/wire"

	"github.com/hanwen/go-fuse/v2/fuse"
	"golang.org/x/sys/unix"
)

func sscan2(s string, a, b *int64) (int, error) { return fmt.Sscan(s, a, b) }

func main() {
	mnt := flag.String("mount", "", "mount point")
	variant := flag.String("variant", "D", "D (the design, F6), W1 (writes behind within an open file), W2 (everything behind)")
	tk := flag.Duration("tk", time.Second, "entry and attribute timeout given to gVisor (t_k)")
	maxWrite := flag.Int("max-write", 1<<20, "max_write offered at INIT")
	bulk := flag.Bool("bulk", true, "BULKREAD a directory's small files on the first miss in it")
	prefetchCap := flag.Int("prefetch-cap", 8<<20, "bytes of BULKREAD replies still to come, at most")
	budget := flag.Int64("contents-budget", 128<<20, "contents cache budget in bytes")
	maxAge := flag.Duration("max-age", 750*time.Millisecond, "freshness: the oldest view an answer may come from")
	pingEvery := flag.Duration("ping", 250*time.Millisecond, "freshness: PING interval")
	blksize := flag.Uint("blksize", 4096, "st_blksize reported")
	keepCache := flag.Bool("keep-cache", false, "probe: FOPEN_KEEP_CACHE on every open")
	accessEnosys := flag.Bool("access-enosys", false, "probe: answer ACCESS with ENOSYS")
	openEnosys := flag.Bool("open-enosys", false, "probe: answer OPEN with ENOSYS")
	elide := flag.Bool("elide-create-trunc", false, "answer the SETATTR size=0 gVisor sends after a CREATE from that CREATE's reply")
	wbOps := flag.Int("wb-window-ops", 1024, "write-behind: queued changes not yet acknowledged, at most")
	wbBytes := flag.Int("wb-window-bytes", 8<<20, "write-behind: queued bytes not yet acknowledged, at most")
	statsPath := flag.String("stats", "", "SIGUSR1 writes the stats here as JSON; SIGUSR2 resets them")
	pidfile := flag.String("pidfile", "", "pid file, written once mounted")
	debug := flag.Bool("debug", false, "go-fuse request log")
	flag.Parse()
	log.SetFlags(log.LstdFlags | log.Lmicroseconds)
	log.SetOutput(os.Stderr)
	_ = unix.Prctl(unix.PR_SET_DUMPABLE, 0, 0, 0, 0)

	f := &FS{RawFileSystem: fuse.NewDefaultRawFileSystem(), start: time.Now(), handles: map[uint64]*handle{}, lru: list.New(),
		cfg: config{variant: *variant, tk: *tk, maxWrite: *maxWrite, bulk: *bulk, prefetchCap: *prefetchCap,
			contentsBudget: *budget, maxAge: *maxAge, pingEvery: *pingEvery, blksize: uint32(*blksize), keepCache: *keepCache,
			accessEnosys: *accessEnosys, openEnosys: *openEnosys, elideCreateTrunc: *elide, wbWindowOps: *wbOps, wbWindowBytes: *wbBytes}}
	f.wbCond = sync.NewCond(&f.mu)
	f.freshCond = sync.NewCond(&f.freshMu)
	f.st.writeSizes = map[int]int64{}
	f.st.setattrKinds = map[string]int64{}
	f.newestP.Store(-int64(time.Hour))
	f.nodes = []*node{nil}
	f.root = f.addNode(nil, "", wire.Attr{Mode: syscall.S_IFDIR | 0o755, Nlink: 2, Ino: 1}, "")
	f.c = &conn{out: wire.NewWriter(os.Stdout, 32<<20), calls: map[uint64]*call{}, acked: map[uint64]bool{}, floor: 1}
	f.rd = wire.NewReader(os.Stdin)
	go f.readLoop(f.rd)

	if err := f.loadTree(); err != nil {
		log.Fatal(err)
	}
	go f.pingLoop()
	f.fresh() // the first PONG: from here the view is vouched for
	log.Printf("tree: %d entries, %d bytes, loaded in %.0f ms", f.st.entries, f.st.treeBytes, f.st.treeLoadMs)

	var extra uint64 = fuse.CAP_ATOMIC_O_TRUNC
	server, err := fuse.NewServer(f, *mnt, &fuse.MountOptions{
		DirectMount: true, DirectMountStrict: true, AllowOther: true, FsName: "b1cfs", Name: "b1cfs",
		MaxWrite: *maxWrite, MaxBackground: 64, ExtraCapabilities: extra, Debug: *debug, DisableSplice: true, DisableReadDirPlus: true,
	})
	if err != nil {
		log.Fatalf("mount: %v", err)
	}
	go server.Serve()
	if err := server.WaitMount(); err != nil {
		log.Fatalf("wait mount: %v", err)
	}
	if *pidfile != "" {
		_ = os.WriteFile(*pidfile, []byte(fmt.Sprint(os.Getpid())), 0o644)
	}
	log.Printf("pid %d mounted on %s variant=%s tk=%s max-write=%d bulk=%v prefetch-cap=%d contents-budget=%d; kernel INIT: %v",
		os.Getpid(), *mnt, *variant, *tk, *maxWrite, *bulk, *prefetchCap, *budget, server.KernelSettings())

	usr := make(chan os.Signal, 4)
	signal.Notify(usr, syscall.SIGUSR1, syscall.SIGUSR2)
	go func() {
		for sig := range usr {
			if sig == syscall.SIGUSR2 {
				f.resetStats()
				continue
			}
			if *statsPath != "" {
				_ = os.WriteFile(*statsPath+".tmp", f.statsJSON(), 0o644)
				_ = os.Rename(*statsPath+".tmp", *statsPath)
			}
		}
	}()
	server.Wait()
}
