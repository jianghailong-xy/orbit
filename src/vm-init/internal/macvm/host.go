//go:build !windows

package macvm

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"regexp"
	"time"

	"golang.org/x/sys/unix"

	"orbit/vm-init/internal/agent"
	"orbit/vm-init/internal/ctl"
	"orbit/vm-init/internal/wire"
)

const (
	maxSkew        = 2 * time.Second
	maxAnswer      = 256 << 10
	callLimit      = 30 * time.Second
	teardownLimit  = time.Minute
	greetEvery     = 100 * time.Millisecond
	greetCallLimit = 5 * time.Second
)

// Clean names a bundle whose saved state is the clean one, and the guest agent that was running when it was saved. The
// agent draws Instance when it starts, so a guest that answers with another one was booted, not restored.
type Clean struct {
	Name     string `json:"name"`
	Instance string `json:"instance"`
}

// Host creates and bakes machines on this Mac.
type Host struct {
	Driver  VmDriver
	Profile string // what the guest agent must say it is
	Clean   Clean

	BootTimeout    time.Duration     // from the VM's start to the agent's answer
	NetworkTimeout time.Duration     // of the network's proof, the wait for the network included
	NetworkEvery   time.Duration     // the pause before the guest tries its network again
	HeartbeatEvery time.Duration     // the watchdog's beat: the disk's check, and a status if none is out
	AnswerLimit    time.Duration     // of one heartbeat's status
	SilenceLimit   time.Duration     // since the last answer; the beat after it gives the guest up
	MinFreeBytes   uint64            // the host keeps at least this much disk free
	Network        wire.NetworkCheck // what a guest must and must not reach
	Log            *log.Logger

	ConsoleLocked func(context.Context) (bool, error)
	FreeBytes     func() (uint64, error)
}

// NewHost has the plan's limits; the caller sets MinFreeBytes and Network for its Mac.
func NewHost(d VmDriver, profile string, clean Clean, bundles string, logger *log.Logger) *Host {
	return &Host{Driver: d, Profile: profile, Clean: clean, BootTimeout: time.Minute, NetworkTimeout: 20 * time.Second,
		NetworkEvery: 500 * time.Millisecond, HeartbeatEvery: 5 * time.Second,
		AnswerLimit: 20 * time.Second, SilenceLimit: time.Minute, Log: logger,
		ConsoleLocked: ConsoleIsLocked, FreeBytes: func() (uint64, error) { return freeBytes(bundles) }}
}

func freeBytes(path string) (uint64, error) {
	var st unix.Statfs_t
	if err := unix.Statfs(path, &st); err != nil {
		return 0, err
	}
	return st.Bavail * uint64(st.Bsize), nil
}

var consoleLockedKey = regexp.MustCompile(`<key>IOConsoleLocked</key>\s*<(true|false)/>`)

func parseConsoleLocked(plist []byte) (bool, error) {
	m := consoleLockedKey.FindSubmatch(plist)
	if m == nil {
		return false, errors.New("ioreg says nothing about the console")
	}
	return string(m[1]) == "true", nil
}

// checkConsole refuses while the console is locked, or when nobody can tell.
func (h *Host) checkConsole(ctx context.Context) error {
	locked, err := h.ConsoleLocked(ctx)
	if err != nil {
		return failed(ConsoleLocked, "The Mac's console could not be checked: "+err.Error())
	}
	if locked {
		return failed(ConsoleLocked, "The Mac that runs macOS sandboxes is locked. Unlock it, then create the sandbox again.")
	}
	return nil
}

func (h *Host) checkDisk() error {
	free, err := h.FreeBytes()
	if err != nil {
		return failed(DiskFull, "The Mac's free disk space could not be read: "+err.Error())
	}
	if free < h.MinFreeBytes {
		return failed(DiskFull, fmt.Sprintf("The Mac has %.1f GiB of disk free and keeps %.1f GiB.", gib(free), gib(h.MinFreeBytes)))
	}
	return nil
}

func gib(b uint64) float64 { return float64(b) / (1 << 30) }

// ask runs one of the host's own ctl verbs and decodes its JSON answer into v. A nil stdin is no input.
func (h *Host) ask(ctx context.Context, name string, stdin []byte, v any, args ...string) error {
	out, errw := limited{max: maxAnswer}, tail{max: logTail}
	stdio := Stdio{Out: &out, Err: &errw}
	if stdin != nil {
		stdio.In = bytes.NewReader(stdin)
	}
	code, err := h.Driver.Exec(ctx, name, args, stdio)
	if err != nil {
		return err
	}
	if code != 0 {
		return fmt.Errorf("ctl %s exited %d: %s", args[0], code, clip(lastLine(errw.b)))
	}
	if err := json.Unmarshal(out.b, v); err != nil {
		return fmt.Errorf("ctl %s answered no JSON: %w", args[0], err)
	}
	return nil
}

// status also returns the guest clock's offset from this one, taken at the round trip's middle.
func (h *Host) status(ctx context.Context, name string) (s agent.Status, skew time.Duration, err error) {
	sent := time.Now()
	if err := h.ask(ctx, name, nil, &s, "status"); err != nil {
		return s, 0, err
	}
	mid := sent.Add(time.Since(sent) / 2)
	utc, err := time.Parse(time.RFC3339Nano, s.UTC)
	if err != nil {
		return s, 0, errors.New("the guest agent's status carries no time")
	}
	return s, utc.Sub(mid), nil
}

// greet waits for the agent's first answer after the VM's start.
func (h *Host) greet(ctx context.Context, name string, p Process, limit time.Duration) (agent.Status, error) {
	gctx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	for {
		cctx, done := context.WithTimeout(gctx, greetCallLimit)
		s, _, err := h.status(cctx, name)
		done()
		if err == nil {
			return s, nil
		}
		select {
		case <-p.Done():
			return s, p.Failure()
		case <-gctx.Done():
			if ctx.Err() != nil {
				return s, context.Cause(ctx)
			}
			return s, failed(BootTimeout, fmt.Sprintf("The guest agent did not answer within %s: %s", limit, clip(err.Error())))
		case <-time.After(greetEvery):
		}
	}
}

// proof is what a restored machine showed before it was called ready; its times are from the clone's start.
type proof struct {
	Machine      string  `json:"machine"`
	CloneMs      int64   `json:"cloneMs"`
	AgentMs      int64   `json:"agentMs"`
	SkewBeforeMs float64 `json:"skewBeforeMs"`
	SkewAfterMs  float64 `json:"skewAfterMs"`
	Network      string  `json:"network"`
	NetworkTries int     `json:"networkTries"` // how often the guest tried its public targets
	NetworkMs    int64   `json:"networkMs"`    // when they last answered
	ReadyMs      int64   `json:"readyMs"`
}

// boot clones the clean state into name, restores it and proves it. After an error nothing of the VM is left.
func (h *Host) boot(ctx context.Context, name string) (p Process, err error) {
	if err := h.checkConsole(ctx); err != nil {
		return nil, err
	}
	if err := h.checkDisk(); err != nil {
		return nil, err
	}
	start := time.Now()
	if err := h.Driver.Clone(ctx, h.Clean.Name, name); err != nil {
		return nil, failed(RestoreFailed, "The clean state could not be cloned: "+clip(err.Error()))
	}
	defer func() {
		if err != nil {
			h.teardown(name)
		}
	}()
	pr := proof{Machine: name, CloneMs: time.Since(start).Milliseconds()}
	p, err = h.Driver.Run(name)
	if err != nil {
		return nil, failed(RestoreFailed, "The VM could not be started: "+clip(err.Error()))
	}
	s, err := h.greet(ctx, name, p, h.BootTimeout)
	if err != nil {
		if f := asFailure(err, RestoreFailed); f.Reason != VMExit {
			return nil, err
		} else if lerr := h.checkConsole(ctx); lerr != nil {
			return nil, lerr // it was locked under the restore
		} else {
			return nil, failed(RestoreFailed, "The clean state did not restore: "+f.Message)
		}
	}
	if s.Proto != wire.Proto || s.Profile != h.Profile {
		return nil, failed(RestoreFailed, fmt.Sprintf("The guest agent speaks protocol %d for profile %q, not %d for %q.",
			s.Proto, clip(s.Profile), wire.Proto, h.Profile))
	}
	if s.Instance != h.Clean.Instance {
		return nil, failed(RestoreFailed, "The guest was booted instead of restored: its agent is not the one in the clean state.")
	}
	pr.AgentMs = time.Since(start).Milliseconds()
	if err := h.setClock(ctx, name, &pr); err != nil {
		return nil, err
	}
	if err := h.checkNetwork(ctx, name, p, start, &pr); err != nil {
		return nil, err
	}
	pr.ReadyMs = time.Since(start).Milliseconds()
	b, _ := json.Marshal(pr)
	h.Log.Printf("ready %s", b)
	return p, nil
}

func (h *Host) setClock(ctx context.Context, name string, pr *proof) error {
	cctx, cancel := context.WithTimeout(ctx, callLimit)
	defer cancel()
	fail := func(what string, err error) error {
		return failed(GuestCheckFailed, what+" failed: "+clip(err.Error()))
	}
	_, before, err := h.status(cctx, name)
	if err != nil {
		return fail("Reading the guest clock", err)
	}
	var set wire.SetTime
	if err := h.ask(cctx, name, nil, &set, "set-time", time.Now().UTC().Format(time.RFC3339Nano)); err != nil {
		return fail("Setting the guest clock", err)
	}
	_, after, err := h.status(cctx, name)
	if err != nil {
		return fail("Reading the guest clock", err)
	}
	pr.SkewBeforeMs, pr.SkewAfterMs = float64(before.Milliseconds()), float64(after.Milliseconds())
	if after.Abs() >= maxSkew {
		return failed(GuestCheckFailed, fmt.Sprintf("The guest clock is %.1f s off after set-time.", after.Seconds()))
	}
	return nil
}

// checkNetwork waits until the guest reaches its public targets, then has it try the private and the public ones in one
// call. Only that call passes a guest. Some restores bring the network up seconds after the agent, and until then a
// private target fails whether it is blocked or not.
func (h *Host) checkNetwork(ctx context.Context, name string, p Process, start time.Time, pr *proof) error {
	cctx, cancel := context.WithTimeout(ctx, h.NetworkTimeout)
	defer cancel()
	public := h.Network
	public.Blocked, public.BlockedUDP = nil, nil
	check := func(nc wire.NetworkCheck) (ck wire.Check, err error) {
		b, _ := json.Marshal(nc)
		if err = h.ask(cctx, name, b, &ck, "check-network"); err == nil && ck.Breach {
			err = failed(NetworkUnconfined, "The guest reached a private target: "+clip(ck.Detail))
		}
		return ck, err
	}
	why := ""
	for {
		pr.NetworkTries++
		ck, err := check(public)
		if err == nil && ck.OK {
			pr.NetworkMs = time.Since(start).Milliseconds()
			ck, err = check(h.Network)
		}
		var breach *Failure
		switch {
		case errors.As(err, &breach) && breach.Reason == NetworkUnconfined:
			return breach
		case err == nil && ck.OK:
			pr.Network = clip(ck.Detail)
			return nil
		case err == nil:
			why = "The guest's public network failed: " + clip(ck.Detail)
		case why == "" || cctx.Err() == nil: // a call that the limit cut short says less than the one before it
			why = "The guest network check did not answer: " + clip(err.Error())
		}
		select {
		case <-p.Done():
			return p.Failure()
		case <-cctx.Done():
			return failed(GuestCheckFailed, why)
		case <-time.After(h.NetworkEvery):
		}
	}
}

// teardown stops the VM and deletes its clone, whatever became of the call that asked.
func (h *Host) teardown(name string) {
	ctx, cancel := context.WithTimeout(context.Background(), teardownLimit)
	defer cancel()
	if err := h.Driver.Stop(ctx, name); err != nil {
		h.Log.Printf("stopping %s: %v", name, err)
	}
	if err := h.Driver.Delete(ctx, name); err != nil {
		h.Log.Printf("deleting %s: %v", name, err)
	}
}

// Bake makes the bundle clean from the bundle image: it boots a clone once, lets the guest settle, and saves it. The VM
// runs under the same network filter as every machine restored from it, which a restore needs.
func (h *Host) Bake(ctx context.Context, image, clean string, bootLimit, settle time.Duration) (c Clean, err error) {
	if err := h.checkConsole(ctx); err != nil {
		return c, err
	}
	if err := h.checkDisk(); err != nil {
		return c, err
	}
	if err := h.Driver.Clone(ctx, image, clean); err != nil {
		return c, err
	}
	defer func() {
		if err != nil {
			h.teardown(clean)
		}
	}()
	p, err := h.Driver.Run(clean)
	if err != nil {
		return c, err
	}
	if _, err := h.greet(ctx, clean, p, bootLimit); err != nil {
		return c, err
	}
	select {
	case <-time.After(settle):
	case <-p.Done():
		return c, p.Failure()
	case <-ctx.Done():
		return c, ctx.Err()
	}
	s, _, err := h.status(ctx, clean)
	if err != nil {
		return c, err
	}
	if s.Profile != h.Profile || s.CommandCount != 0 {
		return c, fmt.Errorf("the guest is not clean: profile %q, %d commands", clip(s.Profile), s.CommandCount)
	}
	if err := h.Driver.Suspend(ctx, clean); err != nil {
		return c, fmt.Errorf("saving the clean state: %w", err)
	}
	return Clean{Name: clean, Instance: s.Instance}, nil
}

// allowed is what a sandbox's client may run: ctl's verbs without the host's own set-time and check-network.
func allowed(args []string) bool {
	return ctl.Mac("").Accepts(args) && args[0] != "set-time" && args[0] != "check-network"
}
