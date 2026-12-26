//go:build !windows

// Package macvm runs macOS sandboxes on a Mac host (docs/macos-sandbox-plan.md §1, §2).
//
// VmDriver is the small interface over a VM manager, and Tart is the one that shells out to Tart. Host and Machine hold
// what does not depend on the manager: a create restores a clone of the clean state and proves it before anyone uses it,
// a watchdog ends a machine for one of the reasons below, and a reset puts a fresh clone in its place.
package macvm

import (
	"context"
	"errors"
	"io"

	"orbit/vm-init/internal/agentlink"
)

// VmDriver is what the host needs of a VM manager. A VM is a bundle of files under its name, with a saved state in it
// or not.
type VmDriver interface {
	// Clone makes the bundle name from the bundle from, its saved state included, sharing its blocks on disk.
	Clone(ctx context.Context, from, name string) error
	// Run starts a VM without a window: from its saved state when it has one, else by booting it. A state that cannot
	// be restored ends the process, or boots the guest instead, so the caller proves which guest answered.
	Run(name string) (Process, error)
	// Suspend saves a running VM's state into its bundle and ends its process.
	Suspend(ctx context.Context, name string) error
	// Exec runs `orbit-mac-agent ctl args…` in the guest and returns its exit code. An error means there is no code. Its
	// output is the guest's, so nothing in it is to be trusted. A caller that has the code may still find stdin.In being
	// read: it ends the reader itself.
	Exec(ctx context.Context, name string, args []string, stdio Stdio) (int, error)
	// Stop ends the VM's processes, if any are left, and returns once they are gone.
	Stop(ctx context.Context, name string) error
	// Delete removes a stopped VM's bundle. A name that has none is no error.
	Delete(ctx context.Context, name string) error
	// Screenshot is a PNG of the guest's screen. What the guest says about a picture that it did take goes to errw, if there is one.
	Screenshot(ctx context.Context, name string, errw io.Writer) ([]byte, error)
	// IP is the guest's own address, on a network only the guest is on.
	IP(ctx context.Context, name string) (string, error)
}

// Process is a running VM together with its network filter.
type Process interface {
	Done() <-chan struct{}
	// Failure says why it ended, once Done is closed: VM_EXIT or HELPER_EXIT.
	Failure() *Failure
}

type Stdio struct {
	In       io.Reader // nil is empty
	Out, Err io.Writer // nil discards
}

// Failure is a termination reason, W§6's where one applies, and its English message.
type Failure = agentlink.Failure

const (
	ConsoleLocked     = "CONSOLE_LOCKED"     // the host's console is locked: nothing can be restored
	BootTimeout       = "BOOT_TIMEOUT"       // the guest agent did not answer in time
	RestoreFailed     = "RESTORE_FAILED"     // the clean state did not come back as it was saved
	GuestCheckFailed  = "GUEST_CHECK_FAILED" // the clock or the public network
	NetworkUnconfined = "NETWORK_UNCONFINED" // the guest reached a private target
	AgentOffline      = "AGENT_OFFLINE"      // no answer for SilenceLimit, or the agent started again
	DiskFull          = "DISK_FULL"          // the host's disk is at its floor
	VMExit            = "VM_EXIT"            // the VM ended by itself
	HelperExit        = "HELPER_EXIT"        // the network filter ended
	ResetFailed       = "RESET_FAILED"       // a reset could not restore and re-prove the machine
)

func failed(reason, message string) *Failure { return &Failure{Reason: reason, Message: message} }

// asFailure is err as a Failure, with reason for one that carries none.
func asFailure(err error, reason string) *Failure {
	var f *Failure
	if errors.As(err, &f) {
		return f
	}
	return failed(reason, err.Error())
}

// limited keeps at most max bytes of what a guest prints, and fails the copy past that.
type limited struct {
	b   []byte
	max int
}

var errTooLong = errors.New("the guest's answer is too long")

func (l *limited) Write(p []byte) (int, error) {
	if len(l.b)+len(p) > l.max {
		return 0, errTooLong
	}
	l.b = append(l.b, p...)
	return len(p), nil
}

// tail keeps the last max bytes written to it.
type tail struct {
	b   []byte
	max int
}

func (t *tail) Write(p []byte) (int, error) {
	t.b = append(t.b, p...)
	if n := len(t.b) - t.max; n > 0 {
		t.b = append(t.b[:0], t.b[n:]...)
	}
	return len(p), nil
}
