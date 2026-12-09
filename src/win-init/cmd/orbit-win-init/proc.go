//go:build linux

package main

import (
	"fmt"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"
)

// PID 1 reaps every process in the Pod. One reaper takes every exit as SIGCHLD reports it and hands each to the
// child that waits for it. Other exits (ctl processes a pods/exec left to PID 1) are dropped: start holds the lock
// from the fork to the registration, so no child of ours ends unregistered, and a kept status could be mistaken for a
// later child's when the kernel reuses the PID.

type child struct {
	name   string
	pid    int
	done   chan struct{}
	status syscall.WaitStatus
}

// describe is how the child ended, in English.
func (c *child) describe() string {
	switch {
	case c.status.Signaled():
		return fmt.Sprintf("%s was killed by signal %d", c.name, int(c.status.Signal()))
	case c.status.Exited():
		return fmt.Sprintf("%s exited with code %d", c.name, c.status.ExitStatus())
	}
	return c.name + " ended"
}

type reaper struct {
	mu      sync.Mutex
	waiting map[int]*child
}

func newReaper() *reaper {
	r := &reaper{waiting: map[int]*child{}}
	sig := make(chan os.Signal, 64)
	signal.Notify(sig, syscall.SIGCHLD)
	go func() {
		tick := time.NewTicker(time.Second) // a SIGCHLD that coalesced with another is caught here
		defer tick.Stop()
		for {
			select {
			case <-sig:
			case <-tick.C:
			}
			r.reap()
		}
	}()
	return r
}

func (r *reaper) reap() {
	for {
		var ws syscall.WaitStatus
		pid, err := syscall.Wait4(-1, &ws, syscall.WNOHANG, nil)
		if err == syscall.EINTR {
			continue
		}
		if err != nil || pid <= 0 {
			return
		}
		r.mu.Lock()
		if c := r.waiting[pid]; c != nil {
			delete(r.waiting, pid)
			c.status = ws
			close(c.done)
		}
		r.mu.Unlock()
	}
}

// start runs argv with stdin from /dev/null and stdout and stderr to logPath (or /dev/null), in its own process
// group.
func (r *reaper) start(name string, argv []string, logPath string) (*child, error) {
	null, err := os.Open(os.DevNull)
	if err != nil {
		return nil, err
	}
	defer null.Close()
	out := null
	if logPath != "" {
		f, err := os.OpenFile(logPath, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0o600)
		if err != nil {
			return nil, err
		}
		defer f.Close()
		out = f
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	p, err := os.StartProcess(argv[0], argv, &os.ProcAttr{
		Env:   []string{"PATH=/usr/sbin:/usr/bin:/sbin:/bin", "HOME=/scratch", "TMPDIR=/scratch/run"},
		Files: []*os.File{null, out, out},
		Sys:   &syscall.SysProcAttr{Setpgid: true},
	})
	if err != nil {
		return nil, fmt.Errorf("starting %s: %w", name, err)
	}
	c := &child{name: name, pid: p.Pid, done: make(chan struct{})}
	_ = p.Release()
	r.waiting[c.pid] = c
	return c, nil
}

// run starts argv and waits for it, for short helpers such as qemu-img.
func (r *reaper) run(name string, argv []string, logPath string, limit time.Duration) error {
	c, err := r.start(name, argv, logPath)
	if err != nil {
		return err
	}
	select {
	case <-c.done:
	case <-time.After(limit):
		c.kill()
		<-c.done
		return fmt.Errorf("%s took longer than %s", name, limit)
	}
	if !c.status.Exited() || c.status.ExitStatus() != 0 {
		return fmt.Errorf("%s", c.describe())
	}
	return nil
}

func (c *child) signal(sig syscall.Signal) {
	select {
	case <-c.done:
	default:
		_ = syscall.Kill(-c.pid, sig)
	}
}

func (c *child) kill() { c.signal(syscall.SIGKILL) }

// stop asks the child to end with SIGTERM and kills it after grace.
func (c *child) stop(grace time.Duration) {
	if c == nil {
		return
	}
	c.signal(syscall.SIGTERM)
	select {
	case <-c.done:
		return
	case <-time.After(grace):
	}
	c.kill()
	select {
	case <-c.done:
	case <-time.After(5 * time.Second):
	}
}

// exited is the child's done channel, or nil (never ready) for a child that does not exist.
func (c *child) exited() <-chan struct{} {
	if c == nil {
		return nil
	}
	return c.done
}
