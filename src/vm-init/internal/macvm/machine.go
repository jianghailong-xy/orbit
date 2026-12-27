//go:build !windows

package macvm

import (
	"context"
	"errors"
	"fmt"
	"io"
	"sync"
	"time"

	"orbit/vm-init/internal/agent"
	"orbit/vm-init/internal/wire"
)

// Phases of a Machine, as W§6's status has them.
const (
	PhaseReady     = "ready"
	PhaseResetting = "resetting"
	PhaseStopping  = "stopping"
	PhaseStopped   = "stopped"
	PhaseFailed    = "failed"
)

var (
	ErrNotReady        = errors.New("The macOS machine is not ready.")
	ErrResetInProgress = errors.New("MACOS_RESET_IN_PROGRESS")
	ErrNotAllowed      = errors.New("The operation is not one a macOS sandbox has.")
)

// Fenced ends a call whose machine was reset or stopped under it; Kind is the end reason of the command it was for.
type Fenced struct{ Kind string }

func (f Fenced) Error() string { return f.Kind }

type State struct {
	Phase       string    `json:"phase"`
	Ready       bool      `json:"ready"`
	Profile     string    `json:"profile"`
	LastProbeAt time.Time `json:"lastProbeAt"`
	ResetID     string    `json:"resetId,omitempty"`
	Failure     *Failure  `json:"failure,omitempty"`
}

// Machine is one sandbox: a restored clone, its watchdog, and the resets that replace it under the same name.
type Machine struct {
	h    *Host
	name string
	life context.Context // ends when the machine is asked to stop
	end  context.CancelFunc
	op   sync.Mutex // held by whoever starts or tears down the VM

	mu     sync.Mutex
	state  State
	fence  context.CancelCauseFunc
	access context.Context // of calls into the present VM
	resets map[string]*resetResult
	done   chan struct{}
}

type resetResult struct {
	done chan struct{}
	err  error
}

// Create restores the clean state into a new clone called name and returns once it has proved itself. A *Failure says why
// not, with nothing left behind.
func (h *Host) Create(ctx context.Context, name string) (*Machine, error) {
	p, err := h.boot(ctx, name)
	if err != nil {
		return nil, err
	}
	m := &Machine{h: h, name: name, resets: map[string]*resetResult{}, done: make(chan struct{})}
	m.life, m.end = context.WithCancel(context.Background())
	m.state.Profile = h.Profile
	m.ready(p)
	return m, nil
}

func (m *Machine) State() State {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.state
}

// Done is closed once the machine has stopped or failed and its clone is gone. State says which.
func (m *Machine) Done() <-chan struct{} { return m.done }

func (m *Machine) ready(p Process) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.life.Err() != nil {
		return // a Stop came while this VM was starting, and tears it down
	}
	m.access, m.fence = context.WithCancelCause(m.life)
	m.state.Phase, m.state.Ready, m.state.LastProbeAt = PhaseReady, true, time.Now().UTC()
	go m.watch(m.access, p)
}

// leave takes a ready machine out of service: calls into it end as kind. It reports whether this caller did it.
func (m *Machine) leave(phase, kind string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if !m.state.Ready {
		return false
	}
	m.state.Phase, m.state.Ready = phase, false
	m.fence(Fenced{kind})
	return true
}

// finish records the machine's end, once its VM and clone are gone.
func (m *Machine) finish(f *Failure) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.state.Phase = PhaseStopped; f != nil {
		m.state.Phase, m.state.Failure = PhaseFailed, f
	}
	m.end()
	close(m.done)
}

// watch is the watchdog of one VM. It ends with the VM's access: a stop or a reset ends the VM itself.
func (m *Machine) watch(access context.Context, p Process) {
	f := m.watchUntil(access, p)
	if f == nil || !m.leave(PhaseStopping, wire.KilledSandboxStop) {
		return
	}
	m.h.Log.Printf("%s: %v", m.name, f)
	m.op.Lock()
	m.h.teardown(m.name)
	m.op.Unlock()
	m.finish(f)
}

// watchUntil asks for one status at a time, and a slow one never holds up the disk's check. A busy guest can take many
// seconds to start the processes that answer (docs/macos-sandbox-research.md), so only a long silence gives it up.
func (m *Machine) watchUntil(access context.Context, p Process) *Failure {
	ctx, cancel := context.WithCancel(access)
	defer cancel()
	go func() {
		select {
		case <-p.Done():
			cancel()
		case <-ctx.Done():
		}
	}()
	type answer struct {
		agent.Status
		err error
	}
	answers := make(chan answer, 1)
	ask := func() {
		actx, done := context.WithTimeout(ctx, m.h.AnswerLimit)
		defer done()
		s, _, err := m.h.status(actx, m.name)
		answers <- answer{s, err}
	}
	t := time.NewTicker(m.h.HeartbeatEvery)
	defer t.Stop()
	asking, last, why := false, time.Now(), ""
	for {
		select {
		case <-ctx.Done():
			if access.Err() != nil {
				return nil
			}
			return p.Failure()
		case a := <-answers:
			asking = false
			switch {
			case a.err != nil:
				why = ": " + clip(a.err.Error())
			case a.Instance != m.h.Clean.Instance:
				return failed(AgentOffline, "The guest agent started again, and its commands are gone.")
			default:
				if silence := time.Since(last); silence > 3*m.h.HeartbeatEvery {
					m.h.Log.Printf("%s: the guest agent answered after %.1f s of silence", m.name, silence.Seconds())
				}
				last = time.Now()
				m.mu.Lock()
				m.state.LastProbeAt = last.UTC()
				m.mu.Unlock()
			}
			continue
		case <-t.C:
		}
		if err := m.h.checkDisk(); err != nil {
			return asFailure(err, DiskFull)
		}
		if silence := time.Since(last); silence >= m.h.SilenceLimit {
			return failed(AgentOffline, fmt.Sprintf("The guest agent has not answered for %.0f s%s", silence.Seconds(), why))
		}
		if !asking {
			asking = true
			go ask()
		}
	}
}

// acquire is the present VM's access, joined with the caller's ctx.
func (m *Machine) acquire(ctx context.Context) (context.Context, func(), error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if !m.state.Ready {
		return nil, nil, ErrNotReady
	}
	access := m.access
	jctx, cancel := context.WithCancelCause(ctx)
	unhook := context.AfterFunc(access, func() { cancel(context.Cause(access)) })
	return jctx, func() { unhook(); cancel(nil) }, nil
}

// Ctl runs a client's `ctl args…` in the guest and returns its exit code. An error that is Fenced means the machine was
// reset or stopped under the call. A command started by `run` outlives a caller that goes.
func (m *Machine) Ctl(ctx context.Context, args []string, stdio Stdio) (int, error) {
	if !allowed(args) {
		return 0, ErrNotAllowed
	}
	jctx, release, err := m.acquire(ctx)
	if err != nil {
		return 0, err
	}
	defer release()
	return m.h.Driver.Exec(jctx, m.name, args, stdio)
}

func (m *Machine) Screenshot(ctx context.Context, errw io.Writer) ([]byte, error) {
	jctx, release, err := m.acquire(ctx)
	if err != nil {
		return nil, err
	}
	defer release()
	sctx, cancel := context.WithTimeout(jctx, callLimit)
	defer cancel()
	return m.h.Driver.Screenshot(sctx, m.name, errw)
}

// Reset is W§6's reset id: live calls end with SANDBOX_RESET, and a new clone takes the VM's place. The result of each id is
// kept, so one that is asked again waits for it or returns it, also after its first caller went. Two at once are refused, and
// a locked console refuses before anything is lost.
func (m *Machine) Reset(ctx context.Context, id string) error {
	if !wire.ValidResetID(id) {
		return errors.New("A reset ID is 32 lowercase hex digits.")
	}
	m.mu.Lock()
	r, resetting := m.resets[id], m.state.Phase == PhaseResetting
	m.mu.Unlock()
	if r == nil {
		if resetting {
			return ErrResetInProgress
		}
		if err := m.h.checkConsole(ctx); err != nil {
			return err
		}
		var err error
		if r, err = m.startReset(id); err != nil {
			return err
		}
	}
	select {
	case <-r.done:
		return r.err
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (m *Machine) startReset(id string) (*resetResult, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if r := m.resets[id]; r != nil {
		return r, nil
	}
	if m.state.Phase == PhaseResetting {
		return nil, ErrResetInProgress
	}
	if !m.state.Ready {
		return nil, ErrNotReady
	}
	r := &resetResult{done: make(chan struct{})}
	m.resets[id] = r
	m.state.Phase, m.state.Ready, m.state.ResetID = PhaseResetting, false, id
	m.fence(Fenced{wire.KilledReset})
	go m.reset(r)
	return r, nil
}

func (m *Machine) reset(r *resetResult) {
	defer close(r.done)
	m.op.Lock()
	defer m.op.Unlock()
	m.h.teardown(m.name)
	if m.life.Err() == nil {
		p, err := m.h.boot(m.life, m.name)
		if err == nil {
			m.ready(p)
			return
		}
		if m.life.Err() == nil {
			f := asFailure(err, ResetFailed)
			if f.Reason != NetworkUnconfined && f.Reason != ConsoleLocked {
				f = failed(ResetFailed, "The reset could not restore and re-prove the machine: "+f.Message)
			}
			r.err = f
			m.finish(f)
			return
		}
	}
	r.err = Fenced{wire.KilledSandboxStop} // Stop finishes the machine
}

// Stop ends the machine, live calls with SANDBOX_STOPPED, and returns once its VM and clone are gone.
func (m *Machine) Stop(ctx context.Context) error {
	m.mu.Lock()
	mine := m.state.Phase == PhaseReady || m.state.Phase == PhaseResetting && m.life.Err() == nil
	if mine {
		m.state.Phase, m.state.Ready = PhaseStopping, false
		m.fence(Fenced{wire.KilledSandboxStop})
		m.end()
	}
	m.mu.Unlock()
	if mine {
		go func() {
			m.op.Lock()
			defer m.op.Unlock()
			select {
			case <-m.done: // the reset it interrupted had failed already
			default:
				m.h.teardown(m.name)
				m.finish(nil)
			}
		}()
	}
	select {
	case <-m.done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}
