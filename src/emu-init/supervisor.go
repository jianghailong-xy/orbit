package main

import (
	"context"
	"crypto/rsa"
	"errors"
	"fmt"
	"os"
	"sync"
	"time"
)

type statusView struct {
	Phase       string     `json:"phase"`
	Ready       bool       `json:"ready"`
	Profile     string     `json:"profile"`
	LastProbeAt *time.Time `json:"lastProbeAt"`
	ResetID     *string    `json:"resetId"`
	Reason      *string    `json:"reason"`
}
type resetResult struct {
	done chan struct{}
	err  error
}
type supervisor struct {
	mu           sync.Mutex
	ctx          context.Context
	access       context.Context
	fence        context.CancelFunc
	state        statusView
	key          *rsa.PrivateKey
	screenshot   func(context.Context) ([]byte, error)
	tunnels      map[string]*tunnel
	resets       map[string]*resetResult
	pending      chan string
	captures     sync.WaitGroup
	captureSlots chan struct{}
}

func newSupervisor(ctx context.Context, profile string) *supervisor {
	return &supervisor{ctx: ctx, state: statusView{Phase: "booting", Profile: profile}, tunnels: map[string]*tunnel{}, resets: map[string]*resetResult{}, pending: make(chan string, 1), captureSlots: make(chan struct{}, 1)}
}
func (s *supervisor) status() statusView { s.mu.Lock(); defer s.mu.Unlock(); return s.state }
func (s *supervisor) revokeLocked(phase, code string) {
	s.state.Phase = phase
	s.state.Ready = false
	for _, t := range s.tunnels {
		t.finish(code)
	}
	clear(s.tunnels)
	if s.fence != nil {
		s.fence()
		s.fence = nil
	}
}
func (s *supervisor) fail(reason string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.revokeLocked("failed", "SANDBOX_STOPPED")
	s.state.Reason = &reason
}
func (s *supervisor) stop() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.state.Phase != "failed" {
		s.revokeLocked("stopping", "SANDBOX_STOPPED")
	}
}
func (s *supervisor) reset(id string) (*resetResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if r := s.resets[id]; r != nil {
		return r, nil
	}
	if s.state.Phase == "resetting" {
		return nil, errors.New("ANDROID_RESET_IN_PROGRESS")
	}
	if !s.state.Ready || s.ctx.Err() != nil {
		return nil, errors.New("Android device is not ready")
	}
	r := &resetResult{done: make(chan struct{})}
	s.resets[id] = r
	s.state.ResetID = &id
	s.revokeLocked("resetting", "ANDROID_DEVICE_RESET")
	s.pending <- id
	return r, nil
}
func (s *supervisor) markReady(ctx context.Context) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	s.access, s.fence = context.WithCancel(ctx)
	now := time.Now().UTC()
	s.state.LastProbeAt = &now
	s.state.Ready = true
	s.state.Phase = "ready"
	return nil
}
func (s *supervisor) capture() ([]byte, error) {
	s.mu.Lock()
	if !s.state.Ready || s.ctx.Err() != nil {
		s.mu.Unlock()
		return nil, errors.New("Android device is not ready")
	}
	select {
	case s.captureSlots <- struct{}{}:
	default:
		s.mu.Unlock()
		return nil, errors.New("Android screen capture is busy")
	}
	ctx, cancel := context.WithTimeout(s.access, 15*time.Second)
	s.captures.Add(1)
	s.mu.Unlock()
	defer func() { cancel(); <-s.captureSlots; s.captures.Done() }()
	b, err := s.screenshot(ctx)
	if err != nil {
		return nil, errors.New("Android screen capture failed")
	}
	return b, nil
}
func (s *supervisor) validate(ctx context.Context, d virtualDevice, reset bool, budget time.Duration) (string, error) {
	boot, cancel := context.WithTimeout(ctx, budget)
	defer cancel()
	var err error
	if reset {
		s.captures.Wait()
		if err = d.restore(boot); err != nil {
			return "", failed("RESET_FAILED", "The emulator could not reload the clean checkpoint.")
		}
	} else {
		err = d.initialize(boot)
	}
	var pid string
	if err == nil {
		pid, err = d.ready(boot)
	}
	if err == nil {
		err = proveIsolation(boot, d)
	}
	if boot.Err() == context.DeadlineExceeded {
		if reset {
			return "", failed("RESET_FAILED", "The clean snapshot did not become ready by the reset deadline.")
		}
		return "", failed("BOOT_TIMEOUT", "Android did not become ready by the boot deadline.")
	}
	if err != nil {
		return "", err
	}
	return pid, s.markReady(ctx)
}
func (s *supervisor) watch(ctx context.Context, d virtualDevice, once bool, budget time.Duration) error {
	pid, err := s.validate(ctx, d, false, budget)
	if err != nil || once {
		return err
	}
	health := time.NewTicker(5 * time.Second)
	defer health.Stop()
	reprobe := time.NewTicker(5 * time.Minute)
	defer reprobe.Stop()
	bad := 0
	for {
		s.mu.Lock()
		access := s.access
		s.mu.Unlock()
		select {
		case <-ctx.Done():
			s.stop()
			return ctx.Err()
		case id := <-s.pending:
			pid, err = s.validate(ctx, d, true, budget)
			s.mu.Lock()
			r := s.resets[id]
			r.err = err
			close(r.done)
			s.mu.Unlock()
			if err != nil {
				return err
			}
			bad = 0
			health.Reset(5 * time.Second)
			reprobe.Reset(5 * time.Minute)
		case <-health.C:
			check, cancel := context.WithTimeout(access, 3*time.Second)
			current, e := d.identity(check)
			cancel()
			if access.Err() != nil {
				continue
			}
			if e == nil && current != pid {
				return failed("SYSTEM_SERVER_CRASH", "The initial system_server exited or was replaced.")
			}
			if e == nil {
				bad = 0
			} else {
				bad++
			}
			if bad >= 3 {
				return failed("ADB_OFFLINE", "Three consecutive authenticated ADB health checks failed.")
			}
		case <-reprobe.C:
			check, cancel := context.WithTimeout(access, 12*time.Second)
			err = d.isolation(check)
			cancel()
			if access.Err() != nil {
				continue
			}
			s.mu.Lock()
			now := time.Now().UTC()
			s.state.LastProbeAt = &now
			s.mu.Unlock()
			if err != nil {
				return err
			}
		}
	}
}

// proofWindow bounds how long a proof that could not be completed is retried.
// adbd answers as soon as the clean snapshot resumes, but the guest clock still
// reads the bake time until Android syncs it, some seconds later and later
// still on a loaded node; until then the guest's public HTTPS check fails
// certificate validity. proveIsolation asks for network time before each
// attempt; the window covers a lost or slow NTP answer. It stays inside the
// boot budget (120 s by default), which bounds the whole startup.
// Each attempt is the full proof, both sides.
var proofWindow = 60 * time.Second

// proveIsolation asks the guest to sync its clock, then runs the full isolation
// proof, and repeats both while the proof reports only PROBE_FAILED, within
// proofWindow. A breach is terminal on first observation.
func proveIsolation(ctx context.Context, d virtualDevice) error {
	start := time.Now()
	wait := 300 * time.Millisecond
	for attempt := 1; ; attempt++ {
		if e := d.syncClock(ctx); e != nil && ctx.Err() == nil {
			fmt.Fprintf(os.Stderr, "Android network time refresh before proof attempt %d: %s\n", attempt, printable(e.Error(), 300))
		}
		err := d.isolation(ctx)
		if err == nil || failureOf(err).Reason != "PROBE_FAILED" {
			return err
		}
		f := failureOf(err)
		if ctx.Err() != nil || time.Since(start)+wait >= proofWindow {
			return failed(f.Reason, fmt.Sprintf("%s Attempts: %d in %s.", f.Message, attempt, time.Since(start).Round(100*time.Millisecond)))
		}
		fmt.Fprintf(os.Stderr, "Android isolation proof attempt %d: %s\n", attempt, f.Message)
		select {
		case <-ctx.Done():
		case <-time.After(wait):
		}
		wait = min(2*wait, 2*time.Second)
	}
}
