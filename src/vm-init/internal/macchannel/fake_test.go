//go:build !windows

package macchannel

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"orbit/vm-init/internal/agent"
	"orbit/vm-init/internal/macvm"
	"orbit/vm-init/internal/wire"
)

// fakeDriver stands in for Tart and its guests. Its guests answer ctl's verbs well enough to see what reached them.
type fakeDriver struct {
	mu      sync.Mutex
	bundles map[string]bool // name → a state is in it
	running map[string]*fakeProcess
	calls   []string
	execs   [][]string        // argv of the clients' execs
	stdin   map[string]string // what each verb's stdin was, once it ended whole
	gate    chan struct{}     // when set, Run waits for it
	pulling chan struct{}     // when set, Pull waits for it
	stuck   bool              // a VM does not stop
	kept    bool              // a VM is not deleted
}

type fakeProcess struct {
	once sync.Once
	done chan struct{}
	f    *macvm.Failure
}

func (p *fakeProcess) Done() <-chan struct{}   { return p.done }
func (p *fakeProcess) Failure() *macvm.Failure { return p.f }
func (p *fakeProcess) exit(reason string) {
	p.once.Do(func() { p.f = &macvm.Failure{Reason: reason, Message: "It ended."}; close(p.done) })
}

func (d *fakeDriver) set(f func()) {
	d.mu.Lock()
	defer d.mu.Unlock()
	f()
}

func (d *fakeDriver) has(name string) (ok bool) {
	d.set(func() { _, ok = d.bundles[name] })
	return ok
}

func (d *fakeDriver) note(format string, a ...any) {
	d.calls = append(d.calls, fmt.Sprintf(format, a...))
}

func (d *fakeDriver) List() (names []string, err error) {
	d.set(func() {
		for name := range d.bundles {
			names = append(names, name)
		}
	})
	return names, nil
}

func (d *fakeDriver) HasState(name string) (ok bool) {
	d.set(func() { ok = d.bundles[name] })
	return ok
}

func (d *fakeDriver) Pull(ctx context.Context, repository, digest, name string, insecure bool) error {
	d.mu.Lock()
	wait := d.pulling
	d.note("pull %s@%s %s %v", repository, digest, name, insecure)
	d.mu.Unlock()
	if wait != nil {
		select {
		case <-wait:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	d.set(func() { d.bundles[name] = false })
	return nil
}

func (d *fakeDriver) Clone(_ context.Context, from, name string) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.note("clone %s %s", from, name)
	state, ok := d.bundles[from]
	if _, exists := d.bundles[name]; exists || !ok {
		return errors.New("cannot clone")
	}
	d.bundles[name] = state
	return nil
}

func (d *fakeDriver) Run(name string) (macvm.Process, error) {
	d.mu.Lock()
	gate := d.gate
	d.mu.Unlock()
	if gate != nil {
		<-gate
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	p := &fakeProcess{done: make(chan struct{})}
	d.running[name] = p
	return p, nil
}

func (d *fakeDriver) Suspend(_ context.Context, name string) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.bundles[name] = true
	d.running[name].exit(macvm.VMExit)
	delete(d.running, name)
	return nil
}

func (d *fakeDriver) Exec(ctx context.Context, name string, args []string, stdio macvm.Stdio) (int, error) {
	d.mu.Lock()
	p := d.running[name]
	d.mu.Unlock()
	if p == nil {
		return 1, nil
	}
	out, errw := stdio.Out, stdio.Err
	if out == nil {
		out = io.Discard
	}
	if errw == nil {
		errw = io.Discard
	}
	in := func() ([]byte, bool) { // as Tart's reader: it may outlive the call
		type result struct {
			b   []byte
			err error
		}
		got := make(chan result, 1)
		go func() {
			var b []byte
			var err error
			if stdio.In != nil {
				b, err = io.ReadAll(stdio.In)
			}
			got <- result{b, err}
		}()
		select {
		case r := <-got:
			if r.err == nil {
				d.set(func() { d.stdin[args[0]] = string(r.b) })
			}
			return r.b, r.err == nil
		case <-ctx.Done():
			return nil, false
		}
	}
	if _, client := stdio.Out.(*output); client {
		d.set(func() { d.execs = append(d.execs, args) })
	}
	switch args[0] {
	case "status":
		_ = json.NewEncoder(out).Encode(agent.Status{Proto: wire.Proto, Profile: "macos26-dev", Instance: "baked",
			UTC: time.Now().UTC().Format(time.RFC3339Nano)})
	case "set-time":
		fmt.Fprintln(out, "{}")
	case "check-network":
		fmt.Fprintln(out, `{"ok":true}`)
	case "run":
		b, whole := in()
		if !whole {
			return 0, context.Cause(ctx)
		}
		_, _ = out.Write(b)
		fmt.Fprint(errw, "to stderr")
		return 7, nil
	case "tar-in":
		if _, whole := in(); !whole {
			return 0, context.Cause(ctx)
		}
	case "tar-out":
		_, _ = out.Write(bytes.Repeat([]byte("0123456789abcdef"), 20<<10)) // 320 KiB
	case "attach": // lasts until something ends it
		fmt.Fprint(out, "attached")
		<-ctx.Done()
		return 0, context.Cause(ctx)
	case "kill":
		return 0, errors.New("tart exec was killed")
	}
	return 0, nil
}

func (d *fakeDriver) Stop(_ context.Context, name string) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.note("stop %s", name)
	if d.stuck {
		return errors.New("it does not stop")
	}
	if p := d.running[name]; p != nil {
		p.exit(macvm.VMExit)
		delete(d.running, name)
	}
	return nil
}

func (d *fakeDriver) Delete(_ context.Context, name string) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.running[name] != nil || d.kept {
		return errors.New("it is not deleted")
	}
	if _, ok := d.bundles[name]; ok {
		d.note("delete %s", name)
	}
	delete(d.bundles, name)
	return nil
}

func (d *fakeDriver) Screenshot(_ context.Context, _ string, errw io.Writer) ([]byte, error) {
	if errw != nil {
		fmt.Fprint(errw, "it may be incomplete")
	}
	return []byte("\x89PNG"), nil
}
func (d *fakeDriver) IP(context.Context, string) (string, error) { return "192.168.64.2", nil }

const (
	token         = "the-apiservers-token-0123456789abcdef"
	operatorToken = "the-operators-token-0123456789abcdef"
	row1          = "11111111-1111-4111-8111-111111111111"
	row2          = "22222222-2222-4222-8222-222222222222"
	row3          = "33333333-3333-4333-8333-333333333333"
)

var (
	digest1 = "sha256:" + strings.Repeat("a1", 32)
	digest2 = "sha256:" + strings.Repeat("b2", 32)
)

func testConfig(t *testing.T, machines int) *Config {
	dir := t.TempDir()
	c := &Config{SchemaVersion: 1, InstanceID: "test-mac", Listen: Listen{Host: "127.0.0.1", Port: 7400}, TokenFile: dir + "/token",
		StateDir: dir, Tart: Tart{Home: dir, Bin: "/t", ExecBin: "/t", NetFilter: "/f"}, MaxMachines: machines, MinFreeBytes: 10,
		Network: wire.NetworkCheck{Blocked: []string{"10.0.0.1:22"}, Resolvers: []string{"8.8.8.8:53"}, PublicHost: "example.com", PublicURL: "https://example.com"},
		Profiles: map[string]Image{
			"macos26-dev": {Digest: digest1, Repository: "10.66.0.3:30500/orbit/macos26-dev", Clean: []string{"orbit-dev-a", "orbit-dev-b"}[:machines]},
			"unbaked":     {Digest: digest2, Repository: "10.66.0.3:30500/orbit/unbaked", Clean: []string{"orbit-new-a", "orbit-new-b"}[:machines]},
		}}
	if err := c.check(); err != nil {
		t.Fatal(err)
	}
	return c
}

// rig is a channel that serves over a real connection, on a Mac whose guests are fake.
type rig struct {
	t   *testing.T
	d   *fakeDriver
	c   *Channel
	url string
	log *syncBuffer
	// Its own: a test server that closes also closes the idle connections of the default client, whoever uses them.
	client *http.Client

	mu     sync.Mutex
	locked bool
	free   uint64
}

type syncBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}

func (s *syncBuffer) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.String()
}

// newRig has the first profile's clean states baked, beside a VM of someone else's.
func newRig(t *testing.T, machines int) *rig {
	d := &fakeDriver{bundles: map[string]bool{"orbit-spike-1": true}, running: map[string]*fakeProcess{}, stdin: map[string]string{}}
	cfg := testConfig(t, machines)
	r := &rig{t: t, d: d, free: 100, log: &syncBuffer{}}
	logger := log.New(r.log, "", 0)
	r.c = New(cfg, d, logger)
	r.c.settle = 10 * time.Millisecond
	for _, vm := range cfg.Profiles["macos26-dev"].Clean {
		d.bundles[vm] = true
		if err := r.c.writeRecord(vm, record{Digest: digest1, Profile: "macos26-dev", Instance: "baked", BakedAt: time.Now()}); err != nil {
			t.Fatal(err)
		}
	}
	makeHost := r.c.newHost
	r.c.newHost = func(profile string, clean macvm.Clean) *macvm.Host {
		h := makeHost(profile, clean)
		h.BootTimeout, h.HeartbeatEvery = 2*time.Second, 50*time.Millisecond
		h.ConsoleLocked = func(context.Context) (bool, error) {
			r.mu.Lock()
			defer r.mu.Unlock()
			return r.locked, nil
		}
		h.FreeBytes = func() (uint64, error) {
			r.mu.Lock()
			defer r.mu.Unlock()
			return r.free, nil
		}
		return h
	}
	s, err := NewServer(r.c, token, operatorToken, logger)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewUnstartedServer(nil)
	server.Config = s.HTTP()
	server.Start()
	r.url, r.client = server.URL, server.Client()
	t.Cleanup(func() {
		d.set(func() { d.stuck, d.kept = false, false })
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		r.c.Stop(ctx)
		if ctx.Err() != nil {
			t.Error("the channel does not stop")
		}
		server.CloseClientConnections()
		server.Close()
	})
	return r
}

func (r *rig) set(f func()) {
	r.mu.Lock()
	defer r.mu.Unlock()
	f()
}

// call is one request with a bearer token; its answer's code is "" for one that was carried out.
func (r *rig) call(bearer, method, path, body string) (status int, code string, answer map[string]any) {
	r.t.Helper()
	req, err := http.NewRequest(method, r.url+path, strings.NewReader(body))
	if err != nil {
		r.t.Fatal(err)
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	resp, err := r.client.Do(req)
	if err != nil {
		r.t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	if len(b) > 0 {
		if err := json.Unmarshal(b, &answer); err != nil {
			r.t.Fatalf("%s %s answered %q", method, path, b)
		}
	}
	code, _ = answer["code"].(string)
	return resp.StatusCode, code, answer
}

func (r *rig) want(status int, code, method, path, body string) map[string]any {
	r.t.Helper()
	got, gotCode, answer := r.call(token, method, path, body)
	if got != status || gotCode != code {
		r.t.Errorf("%s %s %s: %d %q, want %d %q (%v)", method, path, body, got, gotCode, status, code, answer["message"])
	}
	return answer
}

func body(row, profile string) string { return fmt.Sprintf(`{"uid":%q,"profile":%q}`, row, profile) }

func (r *rig) create(row string) {
	r.t.Helper()
	if v := r.want(201, "", "PUT", "/v1/machines/ms-"+row, body(row, "macos26-dev")); v["phase"] != "ready" {
		r.t.Fatalf("created: %v", v)
	}
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(10 * time.Second); !ok(); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatalf("never: %s", what)
		}
	}
}
