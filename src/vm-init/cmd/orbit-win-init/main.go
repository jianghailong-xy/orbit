//go:build linux

// Command orbit-win-init is the Windows sandbox Pod's PID 1 (docs/windows-sandbox-design.md §6). It proves the
// Pod's egress, restores the image's Windows checkpoint under QEMU, proves the guest, and serves ctl calls until the
// Pod stops. `ctl` is the client a pods/exec runs, and `bake` makes the checkpoint an image carries.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"os"
	"os/signal"
	"syscall"
	"time"
)

// failure is a termination reason (§6) and its English message.
type failure struct {
	Reason  string `json:"reason"`
	Message string `json:"message"`
}

func (f *failure) Error() string          { return f.Reason + ": " + f.Message }
func failed(reason, message string) error { return &failure{reason, message} }
func failureOf(err error) *failure {
	var f *failure
	if errors.As(err, &f) {
		return f
	}
	return &failure{"INIT_FAILED", err.Error()}
}

// terminate writes §6's termination message, one bounded JSON object, and returns it.
func terminate(path string, err error) []byte {
	f := failureOf(err)
	b, _ := json.Marshal(f)
	if len(b) > 2048 {
		b, _ = json.Marshal(&failure{f.Reason, "The Windows supervisor failed."})
	}
	_ = os.WriteFile(path, b, 0o644)
	return b
}

func main() {
	p := paths{base: baseDir, scratch: scratch}
	if len(os.Args) >= 2 && os.Args[1] == "ctl" {
		os.Exit(ctlMain(os.Args[2:], p.control(), os.Stdin, os.Stdout, os.Stderr))
	}
	if len(os.Args) >= 2 && os.Args[1] == "bake" {
		os.Exit(bakeMain(os.Args[2:]))
	}
	if len(os.Args) != 2 || (os.Args[1] != "serve" && os.Args[1] != "canary") {
		fmt.Fprintln(os.Stderr, "Expected serve, canary, ctl or bake.")
		os.Exit(2)
	}
	syscall.Umask(0o077)
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	logger := log.New(os.Stderr, "orbit-win-init: ", log.LstdFlags|log.LUTC)
	if err := pod(ctx, os.Args[1] == "canary", p, os.Getenv, newReaper(), logger, os.Stdout); err != nil && ctx.Err() == nil {
		fmt.Fprintln(os.Stderr, string(terminate(termFile, err)))
		os.Exit(1)
	}
}

// pod is a Pod's life: the control socket, then §6's start, then the watchdog until the Pod stops. A canary stops at
// the first ready.
func pod(ctx context.Context, canary bool, p paths, getenv func(string) string, r *reaper, logger *log.Logger, out io.Writer) error {
	set, err := readSettings(getenv)
	if err != nil {
		return failed("PROBE_FAILED", err.Error())
	}
	img, prof, err := readImage(p)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(p.run(), 0o700); err != nil {
		return err
	}
	s := newSupervisor(ctx, p, img, prof, set, r, logger, out)
	l, err := listenControl(p)
	if err != nil {
		return err
	}
	defer l.Close()
	go s.serveControl(l)
	defer s.shutdown()
	return s.run(ctx, canary)
}

// listenControl is PID 1's control socket, 0600.
func listenControl(p paths) (*net.UnixListener, error) {
	_ = os.Remove(p.control())
	l, err := net.ListenUnix("unixpacket", &net.UnixAddr{Name: p.control(), Net: "unixpacket"})
	if err != nil {
		return nil, err
	}
	if err := os.Chmod(p.control(), 0o600); err != nil {
		l.Close()
		return nil, err
	}
	return l, nil
}

// run is §6 steps 1–9, then the watchdog.
func (s *supervisor) run(ctx context.Context, canary bool) error {
	st := newStepTimes(processStart)
	if err := s.outerProof(ctx); err != nil {
		return s.failWith(err)
	}
	st.lap("outerProof")
	kvm, err := os.OpenFile(s.kvm, os.O_RDWR, 0)
	if err != nil {
		return s.failWith(failed("KVM_UNAVAILABLE", "Cannot open the assigned KVM device."))
	}
	kvm.Close()
	m, pr, err := s.boot(ctx, time.Time{}, st)
	if err == nil {
		if err = s.markReady(m, pr); err != nil {
			m.stop()
		}
	}
	if err != nil {
		return s.failWith(err)
	}
	s.printProof(pr)
	if !canary {
		if err := s.watch(ctx); err != nil {
			return s.failWith(err)
		}
	}
	s.stopping()
	return nil
}

// failWith records the reason in the status, fences every call, and returns err.
func (s *supervisor) failWith(err error) error {
	if s.ctx.Err() == nil {
		s.fail(failureOf(err).Reason)
	} else {
		s.stopping()
	}
	return err
}
