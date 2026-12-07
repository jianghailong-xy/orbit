// probe is SUP-LAB's measuring tool (lab only, not product code): spike B1c's b1cprobe, unchanged but for the
// longest single call that watch reports and the access subcommand. The same static binary runs in the sandbox
// (watch, statloop, clock, mmap, access) and on the lab VM beside the runner (mutate).
//
//	b1cprobe mutate -dir D -op create|modify|delete -prefix P -n N -every 137ms   change files, logging when each finished
//	b1cprobe watch -dir D -prefix P -n N -stat -list -read -dur 30s               log when each change is first seen
//	b1cprobe statloop -dir D -n N                                                 time lstat and open+read+close per file
//	b1cprobe clock -dir D -n N                                                    bound the clock offset to the runner
//	b1cprobe mmap FILE                                                            mmap a file read-only and report
//	b1cprobe access FILE r|w|x                                                    call access(2) once and print the errno
package main

import (
	"bufio"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"time"
)

func now() int64 { return time.Now().UnixNano() }

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: b1cprobe mutate|watch|statloop|clock|mmap ...")
		os.Exit(2)
	}
	switch os.Args[1] {
	case "mutate":
		mutate(os.Args[2:])
	case "watch":
		watch(os.Args[2:])
	case "statloop":
		statloop(os.Args[2:])
	case "clock":
		clock(os.Args[2:])
	case "mmap":
		mmapProbe(os.Args[2:])
	case "access":
		accessProbe(os.Args[2:])
	default:
		fmt.Fprintln(os.Stderr, "unknown subcommand")
		os.Exit(2)
	}
}

// content of version k: its length differs between any two versions of one file that are under 211 changes apart
// (211 is prime, and a file is rewritten every 60 or 200 changes), so a size alone tells versions apart.
func content(k int) string { return fmt.Sprintf("v%06d", k) + strings.Repeat("x", k%211) + "\n" }

// mutate changes files on the runner's side and prints "name<TAB>state<TAB>ns" when each change has finished.
func mutate(args []string) {
	fs := flag.NewFlagSet("mutate", flag.ExitOnError)
	dir := fs.String("dir", "", "directory")
	op := fs.String("op", "modify", "create | modify | delete | cycle (create, modify, delete in turn)")
	prefix := fs.String("prefix", "s", "file name prefix")
	n := fs.Int("n", 20, "files")
	rounds := fs.Int("rounds", 1, "passes over the files")
	every := fs.Duration("every", 0, "wait between changes; 0 is a burst")
	_ = fs.Parse(args)
	out := bufio.NewWriterSize(os.Stdout, 1<<20)
	defer out.Flush()
	ver := int(time.Now().Unix() % 100000)
	do1 := func(kind, pre string, i int) {
		name := fmt.Sprintf("%s%d", pre, i)
		p := filepath.Join(*dir, name)
		var state string
		var err error
		switch kind {
		case "create":
			err = os.WriteFile(p, []byte("new\n"), 0o644)
			state = "present"
		case "modify":
			ver++
			c := content(ver)
			err = os.WriteFile(p, []byte(c), 0o644)
			state = fmt.Sprintf("v%06d", ver)
		case "delete":
			err = os.Remove(p)
			state = "absent"
		}
		t := now()
		if err != nil {
			fmt.Fprintf(os.Stderr, "%s %s: %v\n", kind, name, err)
			return
		}
		fmt.Fprintf(out, "%s\t%s\t%s\t%d\n", kind, name, state, t)
		if *every > 0 {
			out.Flush()
			time.Sleep(*every)
		}
	}
	// Several prefixes (comma-separated) are changed in turn at each index, so that separate watchers, one per way of
	// looking, each get their own files.
	do := func(kind string, i int) {
		for _, pre := range strings.Split(*prefix, ",") {
			do1(kind, pre, i)
		}
	}
	for r := 0; r < *rounds; r++ {
		for i := 0; i < *n; i++ {
			if *op == "cycle" {
				do("create", i)
				do("modify", i)
				do("delete", i)
			} else {
				do(*op, i)
			}
		}
	}
}

// watch polls files in the sandbox and prints "view<TAB>name<TAB>state<TAB>ns<TAB>previous ns<TAB>asked ns<TAB>previous
// asked ns" each time a view of a file changes: ns is when the answer came back, asked ns when the call was made (a
// call the daemon holds can return long after it was made). The views:
// stat (lstat by name), list (the directory's listing), read (pread on a descriptor held open), open (open, read,
// close each round).
func watch(args []string) {
	fs := flag.NewFlagSet("watch", flag.ExitOnError)
	dir := fs.String("dir", "", "directory")
	prefix := fs.String("prefix", "s", "file name prefix")
	n := fs.Int("n", 20, "files")
	doStat := fs.Bool("stat", false, "watch by lstat")
	doList := fs.Bool("list", false, "watch by listing")
	doRead := fs.Bool("read", false, "watch by pread on descriptors opened at the start")
	doOpen := fs.Bool("open", false, "watch by open, read and close")
	dur := fs.Duration("dur", 30*time.Second, "how long")
	interval := fs.Duration("interval", time.Millisecond, "pause between rounds")
	_ = fs.Parse(args)
	out := bufio.NewWriterSize(os.Stdout, 1<<20)
	defer out.Flush()
	names := make([]string, *n)
	paths := make([]string, *n)
	for i := range names {
		names[i] = fmt.Sprintf("%s%d", *prefix, i)
		paths[i] = filepath.Join(*dir, names[i])
	}
	// On each transition the line also carries when the previous state was last observed: after a change on the
	// runner, that is the last moment the sandbox was still given the old answer.
	type seen struct {
		state string
		t, t0 int64
	}
	last := map[string]*seen{}
	var maxCall int64
	note := func(view, name, state string, t0, t int64) {
		if t-t0 > maxCall {
			maxCall = t - t0
		}
		k := view + "\x00" + name
		l := last[k]
		if l == nil {
			last[k] = &seen{state, t, t0}
			fmt.Fprintf(out, "%s\t%s\t%s\t%d\t0\t%d\t0\n", view, name, state, t, t0)
			return
		}
		if l.state != state {
			fmt.Fprintf(out, "%s\t%s\t%s\t%d\t%d\t%d\t%d\n", view, name, state, t, l.t, t0, l.t0)
			l.state = state
		}
		l.t, l.t0 = t, t0
	}
	version := func(b []byte) string {
		s := string(b)
		if strings.HasPrefix(s, "v") && len(s) >= 7 {
			return s[:7]
		}
		if strings.HasPrefix(s, "new") {
			return "present"
		}
		return "other"
	}
	fds := make([]*os.File, *n)
	if *doRead {
		for i, p := range paths {
			fds[i], _ = os.Open(p)
		}
	}
	buf := make([]byte, 16)
	end := time.Now().Add(*dur)
	rounds := 0
	var maxRound time.Duration
	for time.Now().Before(end) {
		r0 := time.Now()
		if *doStat {
			for i, p := range paths {
				var st syscall.Stat_t
				t0 := now()
				err := syscall.Lstat(p, &st)
				t := now()
				if err != nil {
					note("stat", names[i], "absent", t0, t)
				} else {
					note("stat", names[i], fmt.Sprintf("size=%d", st.Size), t0, t)
				}
			}
		}
		if *doList {
			t0 := now()
			f, err := os.Open(*dir)
			if err == nil {
				got, _ := f.Readdirnames(-1)
				f.Close()
				t := now()
				seen := make(map[string]bool, len(got))
				for _, g := range got {
					seen[g] = true
				}
				for _, name := range names {
					if seen[name] {
						note("list", name, "present", t0, t)
					} else {
						note("list", name, "absent", t0, t)
					}
				}
			}
		}
		if *doRead {
			for i, f := range fds {
				if f == nil {
					continue
				}
				t0 := now()
				nr, err := f.ReadAt(buf, 0)
				t := now()
				if nr > 0 {
					note("read", names[i], version(buf[:nr]), t0, t)
				} else if err != nil {
					note("read", names[i], "error", t0, t)
				}
			}
		}
		if *doOpen {
			for i, p := range paths {
				t0 := now()
				f, err := os.Open(p)
				if err != nil {
					note("open", names[i], "absent", t0, now())
					continue
				}
				nr, _ := f.ReadAt(buf, 0)
				f.Close()
				note("open", names[i], version(buf[:nr]), t0, now())
			}
		}
		rounds++
		if d := time.Since(r0); d > maxRound {
			maxRound = d
		}
		time.Sleep(*interval)
	}
	out.Flush()
	fmt.Printf("watch: %d rounds, longest %.1f ms, longest call %.1f ms\n", rounds, float64(maxRound)/1e6, float64(maxCall)/1e6)
}

// statloop times one lstat, and one open+read+close, per file under a directory.
func statloop(args []string) {
	fs := flag.NewFlagSet("statloop", flag.ExitOnError)
	dir := fs.String("dir", "", "directory")
	n := fs.Int("n", 2000, "files")
	passes := fs.Int("passes", 3, "passes")
	gap := fs.Duration("gap", 1200*time.Millisecond, "wait between passes (past t_k, so gVisor asks again)")
	_ = fs.Parse(args)
	var files []string
	_ = filepath.WalkDir(*dir, func(p string, d os.DirEntry, err error) error {
		if err == nil && d.Type().IsRegular() && len(files) < *n {
			files = append(files, p)
		}
		if len(files) >= *n {
			return filepath.SkipAll
		}
		return nil
	})
	sort.Strings(files)
	buf := make([]byte, 1)
	for p := 0; p < *passes; p++ {
		time.Sleep(*gap)
		t0 := time.Now()
		for _, f := range files {
			var st syscall.Stat_t
			_ = syscall.Lstat(f, &st)
		}
		d1 := time.Since(t0)
		t0 = time.Now()
		for _, f := range files {
			var st syscall.Stat_t
			_ = syscall.Lstat(f, &st)
		}
		d1b := time.Since(t0)
		time.Sleep(*gap)
		t0 = time.Now()
		for _, f := range files {
			if fh, err := os.Open(f); err == nil {
				_, _ = fh.Read(buf)
				fh.Close()
			}
		}
		d2 := time.Since(t0)
		fmt.Printf("pass %d: %d files; lstat %.1f us each (again at once: %.1f us); open+read+close %.1f us each\n",
			p, len(files), float64(d1)/1e3/float64(len(files)), float64(d1b)/1e3/float64(len(files)), float64(d2)/1e3/float64(len(files)))
	}
}

// clock bounds the offset between this clock and the runner's: a file created through the mount carries the runner's
// ctime, which must fall between this clock's readings before and after the create if the two clocks agree.
func clock(args []string) {
	fs := flag.NewFlagSet("clock", flag.ExitOnError)
	dir := fs.String("dir", "", "directory in the mount")
	n := fs.Int("n", 20, "files")
	_ = fs.Parse(args)
	var lo, hi int64 = -1 << 62, 1 << 62
	for i := 0; i < *n; i++ {
		p := filepath.Join(*dir, fmt.Sprintf("clock%d", i))
		t0 := now()
		f, err := os.OpenFile(p, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
		t1 := now()
		if err != nil {
			fmt.Println("create:", err)
			return
		}
		var st syscall.Stat_t
		_ = syscall.Fstat(int(f.Fd()), &st)
		f.Close()
		os.Remove(p)
		ct := st.Ctim.Sec*1e9 + st.Ctim.Nsec
		// offset = runner clock - sandbox clock, within [ct - t1, ct - t0]
		if ct-t1 > lo {
			lo = ct - t1
		}
		if ct-t0 < hi {
			hi = ct - t0
		}
		time.Sleep(20 * time.Millisecond)
	}
	fmt.Printf("runner clock minus sandbox clock: between %.3f ms and %.3f ms (%d creates)\n", float64(lo)/1e6, float64(hi)/1e6, *n)
}

func mmapProbe(args []string) {
	if len(args) < 1 {
		os.Exit(2)
	}
	f, err := os.Open(args[0])
	if err != nil {
		fmt.Println("open:", err)
		os.Exit(1)
	}
	defer f.Close()
	b, err := syscall.Mmap(int(f.Fd()), 0, 4096, syscall.PROT_READ, syscall.MAP_PRIVATE)
	if err != nil {
		fmt.Printf("mmap %s: %v\n", args[0], err)
		os.Exit(1)
	}
	fmt.Printf("mmap %s: ok, first bytes %q\n", args[0], string(b[:8]))
	_ = syscall.Munmap(b)
}

func accessProbe(args []string) {
	if len(args) != 2 {
		os.Exit(2)
	}
	mode := map[string]uint32{"r": 4, "w": 2, "x": 1}[args[1]]
	if mode == 0 {
		os.Exit(2)
	}
	err := syscall.Access(args[0], mode)
	if err == nil {
		fmt.Printf("access %s %s: ok\n", args[0], args[1])
		return
	}
	name := map[syscall.Errno]string{syscall.EACCES: "EACCES", syscall.EROFS: "EROFS", syscall.ENOSYS: "ENOSYS",
		syscall.EIO: "EIO", syscall.ENOENT: "ENOENT", syscall.EPERM: "EPERM"}[err.(syscall.Errno)]
	fmt.Printf("access %s %s: %s (%v)\n", args[0], args[1], name, err)
}
