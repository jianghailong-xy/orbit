//go:build !windows

package macvm

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"strings"
	"sync"
	"testing"
	"time"

	"orbit/vm-init/internal/agent"
	"orbit/vm-init/internal/wire"
)

// fakeDriver stands in for the VM manager. Its fields say how the next VM behaves; calls counts what the host asked of it.
type fakeDriver struct {
	mu        sync.Mutex
	bundles   map[string]bool // name → a state is in it
	running   map[string]*fakeProcess
	calls     []string
	instance  string        // what a restored guest's agent answers
	skew      time.Duration // of the guest's clock
	silent    bool          // the agent does not answer
	asking    int           // status calls that have not returned
	mostAsked int           // the most of them at once
	dies      *Failure      // the VM ends as soon as it starts
	network   []wire.Check  // answers in order; the last one stays
	asked     []string      // the targets of each check-network
	slowCheck bool          // check-network does not answer
	runGate   chan struct{} // when set, Run waits for it
}

type fakeProcess struct {
	once sync.Once
	done chan struct{}
	f    *Failure
}

func (p *fakeProcess) Done() <-chan struct{} { return p.done }
func (p *fakeProcess) Failure() *Failure     { return p.f }
func (p *fakeProcess) exit(f *Failure)       { p.once.Do(func() { p.f = f; close(p.done) }) }

func newFake() *fakeDriver {
	return &fakeDriver{bundles: map[string]bool{"image": false, "clean": true}, running: map[string]*fakeProcess{},
		instance: "baked", network: []wire.Check{{OK: true, Detail: "all blocked"}}}
}

func (d *fakeDriver) note(format string, a ...any) {
	d.calls = append(d.calls, fmt.Sprintf(format, a...))
}

func (d *fakeDriver) set(f func()) {
	d.mu.Lock()
	defer d.mu.Unlock()
	f()
}

func (d *fakeDriver) count(call string) (n int) {
	d.set(func() {
		for _, c := range d.calls {
			if c == call {
				n++
			}
		}
	})
	return n
}

func (d *fakeDriver) Clone(_ context.Context, from, name string) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.note("clone %s %s", from, name)
	if _, ok := d.bundles[name]; ok {
		return errors.New("file exists")
	}
	state, ok := d.bundles[from]
	if !ok {
		return errors.New("no such bundle")
	}
	d.bundles[name] = state
	return nil
}

func (d *fakeDriver) Run(name string) (Process, error) {
	d.mu.Lock()
	gate := d.runGate
	d.mu.Unlock()
	if gate != nil {
		<-gate
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	d.note("run %s", name)
	p := &fakeProcess{done: make(chan struct{})}
	d.running[name] = p
	if d.dies != nil {
		p.exit(d.dies)
	}
	return p, nil
}

func (d *fakeDriver) Suspend(_ context.Context, name string) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.note("suspend %s", name)
	d.bundles[name] = true
	d.running[name].exit(failed(VMExit, "suspended"))
	delete(d.running, name)
	return nil
}

func (d *fakeDriver) Exec(ctx context.Context, name string, args []string, stdio Stdio) (int, error) {
	d.mu.Lock()
	p, silent := d.running[name], d.silent || d.slowCheck && args[0] == "check-network"
	d.mu.Unlock()
	if p == nil {
		return 1, nil
	}
	select {
	case <-p.done:
		return 1, nil
	default:
	}
	if args[0] == "status" {
		d.set(func() { d.asking++; d.mostAsked = max(d.mostAsked, d.asking) })
		defer d.set(func() { d.asking-- })
	}
	if silent || args[0] == "attach" { // attach stands for a call that lasts
		<-ctx.Done()
		return 0, context.Cause(ctx)
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	answer := func(v any) { _ = json.NewEncoder(stdio.Out).Encode(v) }
	switch args[0] {
	case "status":
		answer(agent.Status{Proto: wire.Proto, Profile: "macos26-dev", Instance: d.instance,
			UTC: time.Now().Add(d.skew).UTC().Format(time.RFC3339Nano)})
	case "set-time":
		to, _ := time.Parse(time.RFC3339Nano, args[1])
		if d.skew < time.Hour { // a clock that will not be set is an hour off
			d.skew = time.Until(to)
		}
		answer(wire.SetTime{UTC: args[1]})
	case "check-network":
		b, _ := io.ReadAll(stdio.In)
		d.asked = append(d.asked, string(b))
		ck := d.network[0]
		if len(d.network) > 1 {
			d.network = d.network[1:]
		}
		answer(ck)
	case "kill":
		return 3, nil
	default:
		return 2, nil
	}
	return 0, nil
}

func (d *fakeDriver) Stop(_ context.Context, name string) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.note("stop %s", name)
	if p := d.running[name]; p != nil {
		p.exit(failed(VMExit, "stopped"))
		delete(d.running, name)
	}
	return nil
}

func (d *fakeDriver) Delete(_ context.Context, name string) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.note("delete %s", name)
	if d.running[name] != nil {
		return errors.New("it is running")
	}
	delete(d.bundles, name)
	return nil
}

func (d *fakeDriver) Screenshot(context.Context, string, io.Writer) ([]byte, error) {
	return pngMagic, nil
}
func (d *fakeDriver) IP(context.Context, string) (string, error) { return "192.168.64.2", nil }

// left fails the test when a VM or a clone outlived its machine.
func (d *fakeDriver) left(t *testing.T) {
	t.Helper()
	d.mu.Lock()
	defer d.mu.Unlock()
	if len(d.running) != 0 || len(d.bundles) != 2 {
		t.Errorf("left behind: running %v, bundles %v", d.running, d.bundles)
	}
}

type testHost struct {
	*Host
	d      *fakeDriver
	mu     sync.Mutex
	locked bool
	free   uint64
	log    bytes.Buffer
}

func newTestHost(t *testing.T) *testHost {
	h := &testHost{d: newFake(), free: 100}
	h.Host = NewHost(h.d, "macos26-dev", Clean{Name: "clean", Instance: "baked"}, "/", log.New(&h.log, "", 0))
	h.BootTimeout, h.HeartbeatEvery, h.MinFreeBytes = 300*time.Millisecond, 20*time.Millisecond, 10
	h.AnswerLimit, h.SilenceLimit = 100*time.Millisecond, 400*time.Millisecond
	h.NetworkTimeout, h.NetworkEvery = 300*time.Millisecond, 10*time.Millisecond
	h.Network = wire.NetworkCheck{Blocked: []string{"10.0.0.1:22"}, BlockedUDP: []string{"10.0.0.1:53"}, PublicHost: "example.com"}
	h.ConsoleLocked = func(context.Context) (bool, error) {
		h.mu.Lock()
		defer h.mu.Unlock()
		return h.locked, nil
	}
	h.FreeBytes = func() (uint64, error) {
		h.mu.Lock()
		defer h.mu.Unlock()
		return h.free, nil
	}
	return h
}

func (h *testHost) set(f func()) {
	h.mu.Lock()
	defer h.mu.Unlock()
	f()
}

func (h *testHost) create(t *testing.T) *Machine {
	t.Helper()
	m, err := h.Create(context.Background(), "m1")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = m.Stop(context.Background()) })
	return m
}

func reason(err error) string {
	var f *Failure
	if errors.As(err, &f) {
		return f.Reason
	}
	return fmt.Sprint(err)
}

func wait(t *testing.T, m *Machine) State {
	t.Helper()
	select {
	case <-m.Done():
	case <-time.After(10 * time.Second):
		t.Fatalf("the machine did not end: %+v", m.State())
	}
	return m.State()
}

func TestCreateProvesTheRestoredGuest(t *testing.T) {
	t.Parallel()
	h := newTestHost(t)
	h.d.skew = -26 * time.Minute // the checkpoint's clock
	m := h.create(t)
	if s := m.State(); s.Phase != PhaseReady || !s.Ready || s.Failure != nil {
		t.Fatalf("state %+v", s)
	}
	if h.d.skew.Abs() > time.Second {
		t.Errorf("the guest clock is still %s off", h.d.skew)
	}
	if err := m.Stop(context.Background()); err != nil {
		t.Fatal(err)
	}
	if s := m.State(); s.Phase != PhaseStopped || s.Ready || s.Failure != nil {
		t.Fatalf("after stop: %+v", s)
	}
	h.d.left(t)
}

// A private target counts as blocked only in a call in which the public ones answered.
func TestCreateWaitsForTheNetwork(t *testing.T) {
	down, up := wire.Check{Detail: "network is unreachable"}, wire.Check{OK: true}
	for _, tc := range []struct {
		name    string
		network []wire.Check
		want    string // the failure's reason
		asked   string // p: the public targets alone, f: all of them
	}{
		{"up at once", []wire.Check{up}, "", "pf"},
		{"up after a few tries", []wire.Check{down, down, down, up}, "", "ppppf"},
		{"down again in the full check", []wire.Check{down, up, down, up}, "", "ppfpf"},
		{"a breach after a slow start", []wire.Check{down, down, up, {Breach: true, Detail: "10.0.0.1:22"}}, NetworkUnconfined, "pppf"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			h := newTestHost(t)
			h.NetworkTimeout = 10 * time.Second
			h.d.network = tc.network
			m, err := h.Create(context.Background(), "m1")
			if tc.want == "" && err != nil || tc.want != "" && reason(err) != tc.want {
				t.Fatalf("got %v, want %q", err, tc.want)
			}
			asked := ""
			for _, a := range h.d.asked {
				if !strings.Contains(a, "example.com") {
					t.Errorf("a check without the public targets: %s", a)
				}
				if strings.Contains(a, "10.0.0.1:22") && strings.Contains(a, "10.0.0.1:53") {
					asked += "f"
				} else {
					asked += "p"
				}
			}
			if asked != tc.asked {
				t.Errorf("the checks were %s, want %s", asked, tc.asked)
			}
			if m != nil {
				_ = m.Stop(context.Background())
			}
			h.d.left(t)
		})
	}
}

// The limit holds while the network never comes up, and against one check that does not end.
func TestCreateStopsWaitingForTheNetwork(t *testing.T) {
	for name, slow := range map[string]bool{"never up": false, "a check that hangs": true} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			h := newTestHost(t)
			h.d.network, h.d.slowCheck = []wire.Check{{Detail: "network is unreachable"}}, slow
			start := time.Now()
			_, err := h.Create(context.Background(), "m1")
			if took := time.Since(start); reason(err) != GuestCheckFailed || took < h.NetworkTimeout || took > 20*h.NetworkTimeout {
				t.Errorf("got %v after %s", err, took)
			}
			if !slow && (!strings.Contains(err.Error(), "network is unreachable") || len(h.d.asked) < 3) {
				t.Errorf("got %v after %d checks", err, len(h.d.asked))
			}
			h.d.left(t)
		})
	}
}

func TestCreateRefusals(t *testing.T) {
	for _, tc := range []struct {
		name   string
		tune   func(h *testHost)
		want   string
		cloned int
	}{
		{"locked console", func(h *testHost) { h.locked = true }, ConsoleLocked, 0},
		{"console unknown", func(h *testHost) {
			h.ConsoleLocked = func(context.Context) (bool, error) { return false, errors.New("no ioreg") }
		}, ConsoleLocked, 0},
		{"disk at its floor", func(h *testHost) { h.free = 9 }, DiskFull, 0},
		{"no clean state", func(h *testHost) { h.Clean.Name = "gone" }, RestoreFailed, 1},
		{"the restore ends the VM", func(h *testHost) { h.d.dies = failed(VMExit, "The VM ended (exit status 0).") }, RestoreFailed, 1},
		{"the filter ends", func(h *testHost) { h.d.dies = failed(HelperExit, "x") }, HelperExit, 1},
		{"the console locks under the restore", func(h *testHost) {
			n := 0
			h.ConsoleLocked = func(context.Context) (bool, error) { n++; return n > 1, nil }
			h.d.dies = failed(VMExit, "permission denied")
		}, ConsoleLocked, 1},
		{"a cold boot instead of a restore", func(h *testHost) { h.d.instance = "another" }, RestoreFailed, 1},
		{"another profile", func(h *testHost) { h.Profile = "macos27-dev" }, RestoreFailed, 1},
		{"a silent agent", func(h *testHost) { h.d.silent = true }, BootTimeout, 1},
		{"a clock that stays wrong", func(h *testHost) { h.d.skew = 2 * time.Hour }, GuestCheckFailed, 1},
		{"a private target answers", func(h *testHost) { h.d.network = []wire.Check{{Breach: true, Detail: "10.0.0.1:22"}} }, NetworkUnconfined, 1},
		{"no public network", func(h *testHost) { h.d.network = []wire.Check{{Detail: "HTTPS failed"}} }, GuestCheckFailed, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			h := newTestHost(t)
			tc.tune(h)
			m, err := h.Create(context.Background(), "m1")
			if m != nil || reason(err) != tc.want {
				t.Fatalf("got %v, want %s", err, tc.want)
			}
			if n := h.d.count("clone clean m1") + h.d.count("clone gone m1"); n != tc.cloned {
				t.Errorf("cloned %d times, want %d", n, tc.cloned)
			}
			h.d.left(t)
		})
	}
}

func TestWatchdog(t *testing.T) {
	for _, tc := range []struct {
		name string
		do   func(h *testHost)
		want string
	}{
		{"the VM ends", func(h *testHost) { h.d.running["m1"].exit(failed(VMExit, "x")) }, VMExit},
		{"the filter ends", func(h *testHost) { h.d.running["m1"].exit(failed(HelperExit, "x")) }, HelperExit},
		{"the agent goes silent", func(h *testHost) { h.d.silent = true }, AgentOffline},
		{"the agent starts again", func(h *testHost) { h.d.instance = "another" }, AgentOffline},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			h := newTestHost(t)
			m := h.create(t)
			call := make(chan error)
			go func() {
				_, err := m.Ctl(context.Background(), []string{"attach", "--frames", "0123456789abcdef", "0"}, Stdio{})
				call <- err
			}()
			time.Sleep(30 * time.Millisecond)
			h.d.set(func() { tc.do(h) })
			if s := wait(t, m); s.Phase != PhaseFailed || s.Ready || s.Failure == nil || s.Failure.Reason != tc.want {
				t.Fatalf("state %+v, failure %v", s, s.Failure)
			}
			if err := <-call; !errors.Is(err, Fenced{wire.KilledSandboxStop}) {
				t.Errorf("a live call ended with %v", err)
			}
			if _, err := m.Ctl(context.Background(), []string{"status"}, Stdio{}); !errors.Is(err, ErrNotReady) {
				t.Errorf("a call after the end got %v", err)
			}
			h.d.left(t)
		})
	}
	t.Run("the disk fills", func(t *testing.T) {
		h := newTestHost(t)
		m := h.create(t)
		h.set(func() { h.free = 9 })
		if s := wait(t, m); s.Failure == nil || s.Failure.Reason != DiskFull {
			t.Fatalf("state %+v", s)
		}
		h.d.left(t)
	})
	t.Run("the disk fills while a status hangs", func(t *testing.T) {
		h := newTestHost(t)
		h.AnswerLimit, h.SilenceLimit = time.Hour, time.Hour
		m := h.create(t)
		h.d.set(func() { h.d.silent = true })
		time.Sleep(60 * time.Millisecond)
		h.set(func() { h.free = 9 })
		if s := wait(t, m); s.Failure == nil || s.Failure.Reason != DiskFull {
			t.Fatalf("state %+v", s)
		}
		h.d.left(t)
	})
	t.Run("a silence within the limit is none", func(t *testing.T) {
		h := newTestHost(t)
		h.SilenceLimit = 2 * time.Second
		m := h.create(t)
		for i := 0; i < 2; i++ {
			h.d.set(func() { h.d.silent = true })
			time.Sleep(400 * time.Millisecond) // several statuses run into their limit
			before := m.State()
			h.d.set(func() { h.d.silent = false })
			time.Sleep(300 * time.Millisecond)
			if s := m.State(); !s.Ready || !s.LastProbeAt.After(before.LastProbeAt) {
				t.Fatalf("state %+v, failure %v", s, s.Failure)
			}
		}
		h.d.set(func() {
			if h.d.mostAsked != 1 {
				t.Errorf("%d statuses at once", h.d.mostAsked)
			}
		})
		if !strings.Contains(h.log.String(), "of silence") {
			t.Errorf("the silence is not logged: %s", h.log.String())
		}
	})
	t.Run("a silent guest is given up in time", func(t *testing.T) {
		h := newTestHost(t)
		m := h.create(t)
		h.d.set(func() { h.d.silent = true })
		s := wait(t, m)
		if silence := time.Since(s.LastProbeAt); silence < h.SilenceLimit || silence > h.SilenceLimit+time.Second {
			t.Errorf("given up after %s", silence)
		}
		if s.Failure == nil || !strings.Contains(s.Failure.Message, "has not answered for 0 s: context deadline exceeded") {
			t.Errorf("failure %v", s.Failure)
		}
		time.Sleep(50 * time.Millisecond) // the last one ends with the watch
		h.d.set(func() {
			if h.d.asking != 0 {
				t.Errorf("%d statuses outlived the machine", h.d.asking)
			}
		})
		h.d.left(t)
	})
}

func TestCtlTakesClientVerbsOnly(t *testing.T) {
	m := newTestHost(t).create(t)
	if code, err := m.Ctl(context.Background(), []string{"kill", "0123456789abcdef"}, Stdio{}); code != 3 || err != nil {
		t.Errorf("kill: %d, %v", code, err)
	}
	for _, args := range [][]string{nil, {"sh"}, {"set-time", "2026-12-22T00:00:00Z"}, {"check-network"}, {"tar-in", "work"}, {"status", "x"}} {
		if _, err := m.Ctl(context.Background(), args, Stdio{}); !errors.Is(err, ErrNotAllowed) {
			t.Errorf("%q: %v", args, err)
		}
	}
}

const resetA, resetB = "0123456789abcdef0123456789abcdef", "fedcba9876543210fedcba9876543210"

func TestReset(t *testing.T) {
	t.Parallel()
	h := newTestHost(t)
	m := h.create(t)
	call := make(chan error)
	go func() {
		_, err := m.Ctl(context.Background(), []string{"attach", "--frames", "0123456789abcdef", "0"}, Stdio{})
		call <- err
	}()
	time.Sleep(20 * time.Millisecond)
	gate := make(chan struct{})
	h.d.set(func() { h.d.runGate = gate })
	gone, cancel := context.WithCancel(context.Background())
	first := make(chan error)
	go func() { first <- m.Reset(gone, resetA) }()
	if err := <-call; !errors.Is(err, Fenced{wire.KilledReset}) {
		t.Errorf("a live call ended with %v", err)
	}
	if err := m.Reset(context.Background(), resetB); !errors.Is(err, ErrResetInProgress) {
		t.Errorf("a second reset at once: %v", err)
	}
	cancel() // the first caller goes; the reset goes on, and its ID still finds it
	if err := <-first; !errors.Is(err, context.Canceled) {
		t.Errorf("the caller that went: %v", err)
	}
	close(gate)
	for i := 0; i < 2; i++ {
		if err := m.Reset(context.Background(), resetA); err != nil {
			t.Fatalf("the same ID again: %v", err)
		}
	}
	if n := h.d.count("clone clean m1"); n != 2 {
		t.Errorf("%d clones, want the create's and one reset's", n)
	}
	if s := m.State(); !s.Ready || s.ResetID != resetA {
		t.Fatalf("state %+v", s)
	}
	if err := m.Reset(context.Background(), resetB); err != nil {
		t.Fatalf("a later reset: %v", err)
	}
	if err := m.Reset(context.Background(), "nope"); err == nil {
		t.Error("a malformed ID was taken")
	}
}

func TestResetRefusedWhileLocked(t *testing.T) {
	t.Parallel()
	h := newTestHost(t)
	m := h.create(t)
	h.set(func() { h.locked = true })
	if err := m.Reset(context.Background(), resetA); reason(err) != ConsoleLocked {
		t.Fatalf("got %v", err)
	}
	if s := m.State(); !s.Ready || h.d.count("stop m1") != 0 {
		t.Fatalf("the machine was touched: %+v", s)
	}
	h.set(func() { h.locked = false })
	if err := m.Reset(context.Background(), resetA); err != nil {
		t.Fatalf("after the unlock: %v", err)
	}
}

func TestResetThatFails(t *testing.T) {
	t.Parallel()
	for want, tune := range map[string]func(d *fakeDriver){
		ResetFailed:       func(d *fakeDriver) { d.instance = "another" },
		NetworkUnconfined: func(d *fakeDriver) { d.network = []wire.Check{{Breach: true}} },
	} {
		h := newTestHost(t)
		h.HeartbeatEvery = time.Minute // the watchdog would see the other agent first
		m := h.create(t)
		h.d.set(func() { tune(h.d) })
		if err := m.Reset(context.Background(), resetA); reason(err) != want {
			t.Errorf("got %v, want %s", err, want)
		}
		if s := wait(t, m); s.Phase != PhaseFailed || s.Failure.Reason != want {
			t.Errorf("state %+v", s)
		}
		h.d.left(t)
	}
}

func TestStopDuringReset(t *testing.T) {
	t.Parallel()
	h := newTestHost(t)
	m := h.create(t)
	h.d.set(func() { h.d.silent = true }) // the reset waits for the agent
	reset := make(chan error)
	go func() { reset <- m.Reset(context.Background(), resetA) }()
	for h.d.count("clone clean m1") < 2 {
		time.Sleep(time.Millisecond)
	}
	if err := m.Stop(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := <-reset; !errors.Is(err, Fenced{wire.KilledSandboxStop}) {
		t.Errorf("the reset ended with %v", err)
	}
	if s := m.State(); s.Phase != PhaseStopped || s.Ready {
		t.Errorf("state %+v", s)
	}
	h.d.left(t)
}

func TestBake(t *testing.T) {
	t.Parallel()
	h := newTestHost(t)
	h.d.set(func() { h.d.instance = "fresh" })
	c, err := h.Bake(context.Background(), "image", "clean2", time.Second, time.Millisecond)
	if err != nil || c != (Clean{Name: "clean2", Instance: "fresh"}) {
		t.Fatalf("got %+v, %v", c, err)
	}
	if !h.d.bundles["clean2"] || len(h.d.running) != 0 {
		t.Errorf("bundles %v, running %v", h.d.bundles, h.d.running)
	}
	h.set(func() { h.locked = true })
	if _, err := h.Bake(context.Background(), "image", "clean3", time.Second, 0); reason(err) != ConsoleLocked {
		t.Errorf("a bake while locked: %v", err)
	}
}

func TestParseConsoleLocked(t *testing.T) {
	for in, want := range map[string]string{
		"<dict>\n\t<key>IOConsoleLocked</key>\n\t<true/>\n":  "true <nil>",
		"<dict>\n\t<key>IOConsoleLocked</key>\n\t<false/>\n": "false <nil>",
		"<dict></dict>": "false ioreg says nothing about the console",
	} {
		if locked, err := parseConsoleLocked([]byte(in)); fmt.Sprint(locked, " ", err) != want {
			t.Errorf("%q: %v, %v", in, locked, err)
		}
	}
}
