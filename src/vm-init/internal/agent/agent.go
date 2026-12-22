// Package agent is the guest's side of the agent channel (docs/windows-sandbox-design.md §7): orbit-win-agent, and in a
// macOS guest the serve half of orbit-mac-agent, which sets Posix (docs/macos-sandbox-plan.md §1).
//
// The agent answers stream 0 (hello, ping, set-time, post-restore, check, df) and serves every stream PID 1 opens:
// run, attach, kill, status, tar-in and tar-out. A command outlives the call that started it: its output is kept in
// ExecRoot\<id>\output as Linux records, and any later call attaches to it from an offset, as in sandbox-init.
//
// The same code builds for Linux, where it serves the supervisor's tests and a Linux test guest: a drive-absolute
// path C:\x then names Root/c/x.
package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"os"
	"sort"
	"sync"
	"time"

	"orbit/vm-init/internal/mux"
	"orbit/vm-init/internal/posixpath"
	"orbit/vm-init/internal/winpath"
	"orbit/vm-init/internal/wire"
)

const (
	defaultOutputCap       = 256 << 20
	defaultUnattachedLimit = 10 * time.Minute
	defaultRetention       = 24 * time.Hour
	defaultSweepEvery      = 5 * time.Second
	callTimeout            = 2 * time.Minute
)

// Agent is one agent process.
type Agent struct {
	Profile  string
	Version  string
	Name     string // the program its notes to a client are from
	Root     string // Linux builds only: the directory C:\ names
	ExecRoot string

	// A macOS guest: paths are POSIX ones, copies keep symbolic links, and a command starts in WorkDir, or in HomeDir
	// without one. No command is an interactive Shell.
	Posix            bool
	WorkDir, HomeDir string
	Shell            []string

	OutputCap       int64
	UnattachedLimit time.Duration
	Retention       time.Duration
	SweepEvery      time.Duration

	// The guest operations, replaceable in tests.
	SetTime     func(time.Time) error
	PostRestore func(context.Context) string
	SecureBoot  func(context.Context) wire.Check
	Evaluation  func(context.Context) wire.Check
	Network     func(context.Context, wire.NetworkCheck) wire.Check
	Df          func(path string) (wire.Df, error)

	Log *log.Logger

	instance string // this process, for a caller to tell it from one that started later

	mu       sync.Mutex
	commands map[string]*command
	stop     chan struct{}
}

// New is an agent with the operating system's operations.
func New(profile, version, execRoot string) *Agent {
	return &Agent{
		Name: "orbit-win-agent", Profile: profile, Version: version, Root: "/", ExecRoot: execRoot,
		WorkDir: `C:\work`, HomeDir: `C:\`, Shell: defaultShell(),
		OutputCap: defaultOutputCap, UnattachedLimit: defaultUnattachedLimit, Retention: defaultRetention,
		SweepEvery: defaultSweepEvery,
		SetTime:    setSystemTime, PostRestore: postRestore, SecureBoot: secureBoot, Evaluation: evaluation,
		Network: CheckNetwork, Df: diskFree,
		Log:      log.New(io.Discard, "", 0),
		instance: newCommandID(), commands: map[string]*command{}, stop: make(chan struct{}),
	}
}

// Start empties the command store (a new agent process starts with no commands) and starts the sweeper.
func (a *Agent) Start() error {
	if err := os.RemoveAll(a.ExecRoot); err != nil {
		return fmt.Errorf("emptying %s: %w", a.ExecRoot, err)
	}
	if err := os.MkdirAll(a.ExecRoot, 0o700); err != nil {
		return err
	}
	go a.sweepLoop()
	return nil
}

// Close stops the sweeper.
func (a *Agent) Close() { close(a.stop) }

func (a *Agent) hello() *wire.Hello {
	return &wire.Hello{Proto: wire.Proto, Profile: a.Profile, AgentVersion: a.Version}
}

// Serve runs one connection over the channel until it ends. Commands keep running; their calls detach.
func (a *Agent) Serve(rw io.ReadWriter) error {
	c := mux.New(rw, mux.Acceptor)
	_ = c.SendControl(wire.Agent{Hello: a.hello()})
	for {
		select {
		case <-c.Done():
			return c.Err()
		case b := <-c.ControlMessages():
			a.control(c, b)
		case s := <-c.Accepted():
			go a.call(s)
		}
	}
}

func (a *Agent) control(c *mux.Conn, b []byte) {
	var m wire.Agent
	if json.Unmarshal(b, &m) != nil {
		return
	}
	switch {
	case m.Hello != nil:
		h := a.hello()
		h.Session = m.Hello.Session
		_ = c.SendControl(wire.Agent{Hello: h})
	case m.Ping != nil:
		_ = c.SendControl(wire.Agent{Pong: &wire.Pong{Seq: m.Ping.Seq, UTC: time.Now().UTC().Format(time.RFC3339Nano)}})
	case m.Call != 0:
		go func() { _ = c.SendControl(a.answer(m)) }()
	}
}

// answer is one call on stream 0.
func (a *Agent) answer(m wire.Agent) wire.Agent {
	ctx, cancel := context.WithTimeout(context.Background(), callTimeout)
	defer cancel()
	r := wire.Agent{Reply: m.Call}
	switch {
	case m.SetTime != nil:
		t, err := time.Parse(time.RFC3339Nano, m.SetTime.UTC)
		if err == nil {
			err = a.SetTime(t)
		}
		if err != nil {
			r.Error = "setting the clock: " + err.Error()
			break
		}
		r.SetTime = &wire.SetTime{UTC: time.Now().UTC().Format(time.RFC3339Nano)}
	case m.PostRestore != nil:
		r.PostRestore = &wire.PostRestore{Detail: a.PostRestore(ctx)}
	case m.Check != nil:
		var ck wire.Check
		switch m.Check.Name {
		case wire.CheckNetwork:
			if m.Check.Network == nil {
				r.Error = "a network check needs its targets"
				return r
			}
			ck = a.Network(ctx, *m.Check.Network)
		case wire.CheckSecureBoot:
			ck = a.SecureBoot(ctx)
		case wire.CheckEvaluation:
			ck = a.Evaluation(ctx)
		default:
			r.Error = fmt.Sprintf("no check named %q", m.Check.Name)
			return r
		}
		ck.Name = m.Check.Name
		r.Check = &ck
	case m.Df != nil:
		p := m.Df.Path
		if p == "" {
			p = a.HomeDir
		}
		if err := a.checkPath(p); err != nil {
			r.Error = err.Error()
			break
		}
		d, err := a.Df(a.fsPath(p))
		if err != nil {
			r.Error = "reading the disk's free space: " + err.Error()
			break
		}
		d.Path = p
		r.Df = &d
	default:
		r.Error = "an unknown call"
	}
	return r
}

// Status is what `ctl status` prints in a macOS guest. Commands are the running ones first, then the newest, and at most
// maxStatusCommands of them, so that a guest that has run thousands still answers in one control message.
type Status struct {
	Proto        int             `json:"proto"`
	Profile      string          `json:"profile"`
	AgentVersion string          `json:"agentVersion"`
	Instance     string          `json:"instance"`
	UTC          string          `json:"utc"`
	CommandCount int             `json:"commandCount"`
	Commands     []CommandStatus `json:"commands"`
}

const maxStatusCommands = 32

func (a *Agent) Status() Status {
	cmds := a.statuses()
	s := Status{Proto: wire.Proto, Profile: a.Profile, AgentVersion: a.Version, Instance: a.instance,
		UTC: time.Now().UTC().Format(time.RFC3339Nano), CommandCount: len(cmds)}
	sort.Slice(cmds, func(i, j int) bool {
		if ri, rj := cmds[i].Exit == nil, cmds[j].Exit == nil; ri != rj {
			return ri
		}
		return cmds[i].StartedAt > cmds[j].StartedAt
	})
	s.Commands = cmds[:min(len(cmds), maxStatusCommands)]
	return s
}

func (a *Agent) checkPath(p string) error {
	if a.Posix {
		return posixpath.Check(p)
	}
	return winpath.Check(p)
}

// call serves one stream PID 1 opened.
func (a *Agent) call(s *mux.Stream) {
	req := s.Request
	fail := func(msg string) { _ = s.Send(wire.Control{Error: msg}) }
	switch req.Op {
	case "run":
		c, err := a.startCommand(req)
		if err != nil {
			fail(err.Error())
			return
		}
		a.attach(s, c, 0)
	case "attach":
		c := a.lookup(req.ID)
		if c == nil {
			fail(fmt.Sprintf("no command %s", req.ID))
			return
		}
		a.attach(s, c, req.Offset)
	case "kill":
		c := a.lookup(req.ID)
		if c == nil {
			fail(fmt.Sprintf("no command %s", req.ID))
			return
		}
		k := a.kill(c, wire.KilledByCtl)
		_ = s.Send(wire.Control{Kill: &k})
	case "status":
		b, _ := json.Marshal(a.Status())
		_ = s.Send(wire.Control{Status: b})
	case "tar-in", "tar-out":
		if err := a.checkPath(req.Path); err != nil {
			fail(err.Error())
			return
		}
		if req.Op == "tar-in" {
			a.tarIn(s, a.fsPath(req.Path))
		} else {
			a.tarOut(s, a.fsPath(req.Path))
		}
	default:
		fail(fmt.Sprintf("an unknown operation %q", req.Op))
	}
}
